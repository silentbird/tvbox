import type { MusicQuality, MusicTrack } from './musicTypes';
import {
  downloadMusicTrack,
  musicOfflineStore,
  musicOwner,
  type OfflineMusicEntry,
} from './musicOffline';

export type MusicDownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'error';

export interface MusicDownloadTaskSnapshot {
  id: string;
  owner: string;
  track: MusicTrack;
  quality: MusicQuality;
  status: MusicDownloadStatus;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  label: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export type MusicDownloadExecutor = (
  input: { owner: string; track: MusicTrack; quality: MusicQuality },
  signal: AbortSignal,
  onProgress: (info: { downloadedBytes: number; totalBytes: number; percent: number; label: string }) => void,
) => Promise<OfflineMusicEntry | void>;

interface InternalTask {
  snapshot: MusicDownloadTaskSnapshot;
  abortController: AbortController | null;
  stopIntent: 'pause' | 'cancel' | null;
}

const MAX_CONCURRENCY = 2;

const defaultExecutor: MusicDownloadExecutor = (input, signal, onProgress) =>
  downloadMusicTrack({
    owner: input.owner,
    track: input.track,
    quality: input.quality,
    bucket: 'offline',
    signal,
    onProgress,
  });

export function createMusicDownloadQueue(
  executor: MusicDownloadExecutor = defaultExecutor,
  isAlreadyOffline: (owner: string, trackId: string) => Promise<boolean> = async (owner, trackId) =>
    Boolean(await musicOfflineStore.getEntry('offline', trackId, owner)),
) {
  const tasks = new Map<string, InternalTask>();
  const runningControllers = new Map<string, AbortController>();
  const listeners = new Set<() => void>();
  let snapshotCache: readonly MusicDownloadTaskSnapshot[] = [];

  const taskId = (owner: string, trackId: string) => `${owner}:${trackId}`;

  function rebuildSnapshot() {
    snapshotCache = Array.from(tasks.values())
      .map(t => t.snapshot)
      .sort((a, b) => {
        const rank = (s: MusicDownloadStatus) =>
          s === 'downloading' ? 0 : s === 'queued' ? 1 : s === 'paused' ? 2 : s === 'error' ? 3 : 4;
        const diff = rank(a.status) - rank(b.status);
        return diff !== 0 ? diff : a.createdAt - b.createdAt;
      });
    listeners.forEach(cb => cb());
  }

  function updateTask(id: string, patch: Partial<MusicDownloadTaskSnapshot>) {
    const task = tasks.get(id);
    if (!task) return;
    task.snapshot = {
      ...task.snapshot,
      ...patch,
      updatedAt: Date.now(),
    };
    rebuildSnapshot();
  }

  function pump() {
    while (runningControllers.size < MAX_CONCURRENCY) {
      const next = Array.from(tasks.values()).find(t => t.snapshot.status === 'queued');
      if (!next) break;
      void runTask(next);
    }
  }

  async function runTask(task: InternalTask) {
    const id = task.snapshot.id;
    const controller = new AbortController();
    runningControllers.set(id, controller);
    task.abortController = controller;
    task.stopIntent = null;

    updateTask(id, {
      status: 'downloading',
      error: undefined,
      label: '准备下载…',
    });

    try {
      const already = await isAlreadyOffline(task.snapshot.owner, task.snapshot.track.id);
      if (already && tasks.get(id)?.abortController === controller) {
        updateTask(id, {
          status: 'completed',
          percent: 100,
          label: '已在本机离线库中',
        });
        return;
      }

      await executor(
        {
          owner: task.snapshot.owner,
          track: task.snapshot.track,
          quality: task.snapshot.quality,
        },
        controller.signal,
        info => {
          if (tasks.get(id)?.abortController !== controller) return;
          updateTask(id, {
            downloadedBytes: info.downloadedBytes,
            totalBytes: info.totalBytes,
            percent: info.percent,
            label: info.label,
          });
        },
      );

      if (tasks.get(id)?.abortController === controller) {
        updateTask(id, {
          status: 'completed',
          percent: 100,
          label: '已离线缓存',
          error: undefined,
        });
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
              label: '已暂停',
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
      }
    } finally {
      if (task.abortController === controller) {
        task.abortController = null;
        task.stopIntent = null;
      }
      if (runningControllers.get(id) === controller) {
        runningControllers.delete(id);
      }
      pump();
    }
  }

  function enqueueTrack(
    track: MusicTrack,
    quality: MusicQuality,
    owner = musicOwner(),
  ): MusicDownloadTaskSnapshot {
    const id = taskId(owner, track.id);
    const existing = tasks.get(id);
    if (existing && (existing.snapshot.status === 'downloading' || existing.snapshot.status === 'queued')) {
      return existing.snapshot;
    }
    const now = Date.now();
    const snapshot: MusicDownloadTaskSnapshot = {
      id,
      owner,
      track,
      quality,
      status: 'queued',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      label: '等待下载…',
      createdAt: now,
      updatedAt: now,
    };
    tasks.set(id, {
      snapshot,
      abortController: null,
      stopIntent: null,
    });
    rebuildSnapshot();
    pump();
    return tasks.get(id)?.snapshot ?? snapshot;
  }

  function enqueueBatch(
    tracks: MusicTrack[],
    quality: MusicQuality,
    owner = musicOwner(),
  ): number {
    let added = 0;
    const now = Date.now();
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (!track?.id) continue;
      const id = taskId(owner, track.id);
      const existing = tasks.get(id);
      if (existing && (existing.snapshot.status === 'downloading' || existing.snapshot.status === 'queued')) {
        continue;
      }
      tasks.set(id, {
        snapshot: {
          id,
          owner,
          track,
          quality,
          status: 'queued',
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 0,
          label: '等待下载…',
          createdAt: now + i,
          updatedAt: now + i,
        },
        abortController: null,
        stopIntent: null,
      });
      added++;
    }
    if (added > 0) {
      rebuildSnapshot();
      pump();
    }
    return added;
  }

  function pause(trackId: string, owner = musicOwner()) {
    const id = taskId(owner, trackId);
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

  function resume(trackId: string, owner = musicOwner()) {
    const id = taskId(owner, trackId);
    const task = tasks.get(id);
    if (!task) return;
    if (task.snapshot.status === 'paused' || task.snapshot.status === 'error') {
      updateTask(id, { status: 'queued', error: undefined, label: '等待重试…' });
      pump();
    }
  }

  function retry(trackId: string, owner = musicOwner()) {
    resume(trackId, owner);
  }

  function cancel(trackId: string, owner = musicOwner()) {
    const id = taskId(owner, trackId);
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
      if (task.snapshot.status === 'completed') {
        tasks.delete(id);
        changed = true;
      }
    }
    if (changed) rebuildSnapshot();
  }

  function getTask(trackId: string, owner = musicOwner()): MusicDownloadTaskSnapshot | undefined {
    return tasks.get(taskId(owner, trackId))?.snapshot;
  }

  return {
    enqueueTrack,
    enqueueBatch,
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
    getSnapshot(): readonly MusicDownloadTaskSnapshot[] {
      return snapshotCache;
    },
  };
}

export const musicDownloadQueue = createMusicDownloadQueue();
