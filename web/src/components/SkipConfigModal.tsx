import { useEffect, useState } from 'react';
import { FastForward, Trash2, X } from 'lucide-react';
import { formatDuration } from '../lib/player';
import type { SkipConfig } from '../lib/types';

interface SkipConfigModalProps {
  open: boolean;
  config: SkipConfig;
  currentTime: number;
  duration: number;
  onClose: () => void;
  onSave: (patch: Partial<SkipConfig>) => Promise<void> | void;
}

export function SkipConfigModal({
  open,
  config,
  currentTime,
  duration,
  onClose,
  onSave,
}: SkipConfigModalProps) {
  const [introSec, setIntroSec] = useState(config.introSec);
  const [outroSec, setOutroSec] = useState(config.outroSec);
  const [autoNext, setAutoNext] = useState(config.autoNext);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setIntroSec(config.introSec);
    setOutroSec(config.outroSec);
    setAutoNext(config.autoNext);
  }, [open, config]);

  if (!open) return null;

  const remainingSec = duration > 0 ? Math.max(0, Math.floor(duration - currentTime)) : 0;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        introSec: Math.max(0, Math.min(1800, Math.floor(introSec || 0))),
        outroSec: Math.max(0, Math.min(1800, Math.floor(outroSec || 0))),
        autoNext,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setSaving(true);
    try {
      await onSave({ introSec: 0, outroSec: 0, autoNext: true });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-white/12 bg-[#12141a] p-5 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FastForward className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-white">跳过片头 / 片尾</h2>
              <p className="text-xs text-zinc-400">按当前剧集记住设置，切换集数自动生效</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div className="rounded-xl border border-white/8 bg-white/[0.025] p-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">片头时长（秒）</span>
              <span className="text-amber-300 tabular-nums">
                {introSec > 0 ? formatDuration(introSec) : '不跳过'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                max={1800}
                value={introSec}
                onChange={e => setIntroSec(Math.max(0, Number(e.target.value) || 0))}
                className="w-28 rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-xs text-white focus:border-amber-400/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={currentTime <= 0}
                onClick={() => setIntroSec(Math.min(1800, Math.floor(currentTime)))}
                className="flex-1 rounded-xl border border-amber-400/30 bg-amber-400/12 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20 disabled:opacity-40"
              >
                设为当前位置 ({formatDuration(currentTime)})
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-white/8 bg-white/[0.025] p-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">片尾时长（距结束秒数）</span>
              <span className="text-amber-300 tabular-nums">
                {outroSec > 0 ? `最后 ${formatDuration(outroSec)}` : '不提前切集'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                max={1800}
                value={outroSec}
                onChange={e => setOutroSec(Math.max(0, Number(e.target.value) || 0))}
                className="w-28 rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-xs text-white focus:border-amber-400/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={remainingSec <= 0 || remainingSec > 1800}
                onClick={() => setOutroSec(remainingSec)}
                className="flex-1 rounded-xl border border-amber-400/30 bg-amber-400/12 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20 disabled:opacity-40"
              >
                设为当前剩余 ({formatDuration(remainingSec)})
              </button>
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/8 bg-white/[0.025] px-3.5 py-3 text-xs text-zinc-200">
            <span>进入片尾或播完时 5 秒倒计时自动连播下一集</span>
            <input
              type="checkbox"
              checked={autoNext}
              onChange={e => setAutoNext(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
          </label>
        </div>

        <div className="mt-5 flex items-center justify-between">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs text-zinc-400 hover:border-rose-400/40 hover:text-rose-200"
          >
            <Trash2 className="h-3.5 w-3.5" />
            重置默认
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 px-4 py-2 text-xs text-zinc-300 hover:bg-white/10"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
            >
              保存设置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
