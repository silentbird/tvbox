import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[#0b0c10] p-6 text-center text-zinc-100">
          <AlertTriangle className="h-10 w-10 text-amber-400" />
          <h1 className="mt-3 text-lg font-semibold text-white">页面发生异常</h1>
          <p className="mt-2 max-w-lg rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 font-mono text-xs text-rose-300">
            {this.state.error.message}
          </p>
          <div className="mt-5 flex gap-3">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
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
