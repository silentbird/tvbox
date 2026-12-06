import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { isChunkLoadError, reloadOnceForStaleChunk } from '../lib/chunkReload';

interface State {
  error: Error | null;
  reloadingForUpdate: boolean;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, reloadingForUpdate: false };

  static getDerivedStateFromError(error: Error): State {
    return { error, reloadingForUpdate: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info);
    if (isChunkLoadError(error) && reloadOnceForStaleChunk()) {
      this.setState({ reloadingForUpdate: true });
    }
  }

  render() {
    if (this.state.reloadingForUpdate) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#0b0c10] p-6 text-center text-zinc-200">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
          <p className="text-xs text-zinc-400">检测到新版前端资源，正在自动刷新页面…</p>
        </div>
      );
    }
    if (this.state.error) {
      const staleChunk = isChunkLoadError(this.state.error);
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[#0b0c10] p-6 text-center text-zinc-100">
          <AlertTriangle className="h-10 w-10 text-amber-400" />
          <h1 className="mt-3 text-lg font-semibold text-white">
            {staleChunk ? '站点已更新，请刷新加载最新版本' : '页面发生异常'}
          </h1>
          <p className="mt-2 max-w-lg rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 font-mono text-xs text-rose-300">
            {this.state.error.message}
          </p>
          <div className="mt-5 flex gap-3">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null, reloadingForUpdate: false });
                window.location.href = '/';
              }}
              className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
            >
              返回首页
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl border border-white/12 bg-white/8 px-4 py-2 text-xs text-zinc-200 hover:bg-white/12"
            >
              刷新页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
