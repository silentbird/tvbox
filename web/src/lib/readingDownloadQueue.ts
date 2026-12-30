import { isRichEbookFormat, type ReadingBook, type ReadingLibrary } from '../../server/shared/reading';
import type { Chapter } from './readingApi';
import { downloadRange, type DownloadProgressInfo } from './readingOffline';

export type ReadingDownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface ReadingDownloadTaskSnapshot {
  id: string;
  owner: string;
  bookId: string;
  bookTitle: string;
  bookKind: ReadingBook['kind'];
  bookFormat: ReadingBook['format'];
  startIndex: number;
  endIndex: number;
  completed: number;
  total: number;
  bytes: number;
  /** Fractional overall progress in [0, 1], including within-chapter comic image progress. */
  progress: number;
  newlyCached: number;
  skipped: number;
  label: string;
  status: ReadingDownloadStatus;
  error?: string;
  swReady?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueReadingDownloadInput {
  owner: string;
  book: ReadingBook;
  chapters: Chapter[];
  library: ReadingLibrary;
  startIndex: number;
  endIndex: number;
}

export type ReadingDownloadExecutor = (
  input: EnqueueReadingDownloadInput,
  signal: AbortSignal,
  onStatus: (label: string) => void,
  onProgress: (info: DownloadProgressInfo) => void,
) => Promise<void>;

interface InternalTask {
  snapshot: ReadingDownloadTaskSnapshot;
  input: EnqueueReadingDownloadInput;
  abortController: AbortController | null;
  stopIntent: 'pause' | 'cancel' | null;
}

const defaultExecutor: ReadingDownloadExecutor = (input, signal, onStatus, onProgress) =>
  downloadRange(
    input.owner,
    input.book,
    input.chapters,
    input.library,
    input.startIndex,
    input.endIndex,
    signal,
    onStatus,
    onProgress,
  );

export function createReadingDownloadQueue(executor: ReadingDownloadExecutor = defaultExecutor) {
  const tasks = new Map<string, InternalTask>();
  const listeners = new Set<() => void>();
  const changeListeners = new Set<(owner: string, bookId: string) => void>();
  let snapshotCache: readonly ReadingDownloadTaskSnapshot[] = [];
  let runningTaskId: string | null = null;
  let runningController: AbortController | null = null;

  const taskKey = (owner: string, bookId: string) => `${owner}:${bookId}`;

  function rebuildSnapshot() {
    snapshotCache = Array.from(tasks.values())
      .map(t => t.snapshot)
      .sort((a, b) => {
        const rank = (s: ReadingDownloadStatus) =>
          s === 'downloading' ? 0 : s === 'queued' ? 1 : s === 'paused' ? 2 : s === 'error' ? 3 : 4;
        const diff = rank(a.status) - rank(b.status);
        return diff !== 0 ? diff : b.updatedAt - a.updatedAt;
      });
    listeners.forEach(cb => cb());
  }

  function updateTask(id: string, patch: Partial<ReadingDownloadTaskSnapshot>) {
    const task = tasks.get(id);
    if (!task) return;
    task.snapshot = {
      ...task.snapshot,
      ...patch,
      updatedAt: Date.now(),
    };
    rebuildSnapshot();
  }

  function notifyDownloadsChanged(owner: string, bookId: string) {
    changeListeners.forEach(cb => {
      try {
        cb(owner, bookId);
      } catch {
        // ignore listener failure
      }
    });
  }

  function pump() {
    if (runningTaskId) return;
    const next = Array.from(tasks.values()).find(t => t.snapshot.status === 'queued');
    if (!next) return;
    void runTask(next);
  }

  async function runTask(task: InternalTask) {
    const id = task.snapshot.id;
    runningTaskId = id;
    const controller = new AbortController();
    runningController = controller;
    task.abortController = controller;
    task.stopIntent = null;
    updateTask(id, {
      status: 'downloading',
      error: undefined,
      label: task.snapshot.completed > 0 ? '正在续传…' : '准备离线缓存…',
    });

    try {
      let lastCompletedLabel = '';
      await executor(
        task.input,
        controller.signal,
        label => {
          if (tasks.get(id)?.abortController !== controller) return;
          updateTask(id, { label });
        },
        info => {
          if (tasks.get(id)?.abortController !== controller) return;
          const safeTotal = Math.max(1, info.total);
          const ratio = typeof info.progress === 'number'
            ? Math.max(0, Math.min(1, info.progress))
            : Math.max(0, Math.min(1, info.completed / safeTotal));
          if (ratio >= 1 && info.label) {
            lastCompletedLabel = info.label;
          }
          const currentSnap = tasks.get(id)?.snapshot;
          updateTask(id, {
            completed: info.completed,
            total: safeTotal,
            bytes: info.bytes,
            progress: ratio,
            newlyCached: info.newlyCached ?? currentSnap?.newlyCached ?? 0,
            skipped: info.skipped ?? currentSnap?.skipped ?? 0,
            label: info.label,
            swReady: info.swReady,
          });
          if (info.committed) {
            notifyDownloadsChanged(task.input.owner, task.input.book.id);
          }
        },
      );
      if (tasks.get(id)?.abortController === controller) {
        const snap = tasks.get(id)!.snapshot;
        const unit = snap.bookKind === 'novel' ? '章' : snap.bookFormat === 'online' || snap.bookFormat === 'pepper' ? '话' : '页';
        const doneLabel = lastCompletedLabel
          || (snap.newlyCached === 0 && snap.skipped > 0
            ? `所选 ${snap.total} ${unit}均已在本地缓存`
            : '已缓存到本机');
        updateTask(id, {
          status: 'completed',
          completed: snap.total,
          progress: 1,
          label: doneLabel,
          error: undefined,
        });
        notifyDownloadsChanged(task.input.owner, task.input.book.id);
      }
    } catch (err) {
      const current = tasks.get(id);
      if (current && current.abortController === controller) {
        const aborted =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError');
        if (aborted) {
          if (current.stopIntent === 'cancel') {
            tasks.delete(id);
            rebuildSnapshot();
          } else {
            updateTask(id, {
              status: 'paused',
              label: '已暂停，已完成章节已保留',
              error: undefined,
            });
          }
        } else {
          const message =
            err instanceof DOMException && err.name === 'QuotaExceededError'
              ? '本机空间不足，请先清理缓存'
              : err instanceof Error && err.message
                ? err.message
                : '下载失败，请重试';
          updateTask(id, {
            status: 'error',
            label: message,
            error: message,
          });
        }
        notifyDownloadsChanged(task.input.owner, task.input.book.id);
      }
    } finally {
      if (task.abortController === controller) {
        task.abortController = null;
        task.stopIntent = null;
      }
      if (runningController === controller) {
        runningTaskId = null;
        runningController = null;
      }
      pump();
    }
  }

  function enqueue(input: EnqueueReadingDownloadInput): ReadingDownloadTaskSnapshot {
    const id = taskKey(input.owner, input.book.id);
    const existing = tasks.get(id);
    if (existing?.abortController) {
      const oldController = existing.abortController;
      existing.stopIntent = 'cancel';
      existing.abortController.abort();
      existing.abortController = null;
      if (runningController === oldController) {
        runningTaskId = null;
        runningController = null;
      }
    }

    const total = isRichEbookFormat(input.book.format)
      ? 1
      : Math.max(1, input.endIndex - input.startIndex + 1);
    const now = Date.now();
    const snapshot: ReadingDownloadTaskSnapshot = {
      id,
      owner: input.owner,
      bookId: input.book.id,
      bookTitle: input.book.title,
      bookKind: input.book.kind,
      bookFormat: input.book.format,
      startIndex: input.startIndex,
      endIndex: input.endIndex,
      completed: 0,
      total,
      bytes: 0,
      progress: 0,
      newlyCached: 0,
      skipped: 0,
      label: '排队等待下载…',
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    };
    tasks.set(id, {
      snapshot,
      input,
      abortController: null,
      stopIntent: null,
    });
    rebuildSnapshot();
    pump();
    return tasks.get(id)?.snapshot ?? snapshot;
  }

  function pause(owner: string, bookId: string) {
    const id = taskKey(owner, bookId);
    const task = tasks.get(id);
    if (!task) return;
    if (task.snapshot.status === 'queued') {
      updateTask(id, { status: 'paused', label: '已暂停' });
      return;
    }
    if (task.snapshot.status === 'downloading' && task.abortController) {
      task.stopIntent = 'pause';
      task.abortController.abort();
    }
  }

  function resume(owner: string, bookId: string) {
    const id = taskKey(owner, bookId);
    const task = tasks.get(id);
    if (!task) return;
    if (task.snapshot.status === 'paused' || task.snapshot.status === 'error') {
      updateTask(id, {
        status: 'queued',
        error: undefined,
        label: '排队续传中…',
      });
      pump();
    }
  }

  function retry(owner: string, bookId: string) {
    resume(owner, bookId);
  }

  function cancel(owner: string, bookId: string) {
    const id = taskKey(owner, bookId);
    const task = tasks.get(id);
    if (!task) return;
    if (task.snapshot.status === 'downloading' && task.abortController) {
      task.stopIntent = 'cancel';
      task.abortController.abort();
      return;
    }
    tasks.delete(id);
    rebuildSnapshot();
  }

  function clearFinished(owner?: string) {
    let changed = false;
    for (const [id, task] of tasks.entries()) {
      if (owner && task.snapshot.owner !== owner) continue;
      if (task.snapshot.status === 'completed' || task.snapshot.status === 'cancelled') {
        tasks.delete(id);
        changed = true;
      }
    }
    if (changed) rebuildSnapshot();
  }

  function getTask(owner: string, bookId: string): ReadingDownloadTaskSnapshot | undefined {
    return tasks.get(taskKey(owner, bookId))?.snapshot;
  }

  return {
    enqueue,
    pause,
    resume,
    retry,
    cancel,
    clearFinished,
    getTask,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onDownloadsChanged(listener: (owner: string, bookId: string) => void) {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    getSnapshot(): readonly ReadingDownloadTaskSnapshot[] {
      return snapshotCache;
    },
  };
}

export const readingDownloadQueue = createReadingDownloadQueue();
