import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioWaveform,
  ChevronDown,
  ChevronUp,
  Cpu,
  Headphones,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  Waves,
  X,
} from 'lucide-react';
import {
  MUSIC_DEVICE_PROFILES,
  MUSIC_DSP_PRESETS,
  MUSIC_EQ_BANDS,
  MUSIC_EQ_BAND_LABELS,
  MUSIC_REVERB_PRESETS,
  computeEffectiveBands,
  computeEffectivePeqFilters,
  computeEffectivePreampDb,
  computeEqFrequencyResponse,
  formatMusicAudioSpec,
  isDspProcessingActive,
} from '../../lib/musicDspConfig';
import {
  BUILTIN_HEADPHONE_PROFILES,
  findHeadphoneProfile,
  formatHeadphoneLabel,
  getAllHeadphoneProfiles,
  normalizeOutputDeviceKey,
} from '../../lib/musicHeadphonePeq';
import { useMusicPlayer } from '../../lib/musicPlayerContext';
import type { MusicAudioPathKind, MusicQuality } from '../../lib/musicTypes';

const QUALITY_CHOICES: ReadonlyArray<{ id: MusicQuality; label: string; sub: string }> = [
  { id: 'hires', label: 'Hi-Res 母带', sub: '24bit/96kHz+' },
  { id: 'flac', label: '无损 FLAC', sub: '16bit/44.1kHz' },
  { id: '320k', label: '高品 320k', sub: 'MP3/AAC' },
  { id: '128k', label: '标准 128k', sub: '省流' },
];

function audioPathLabel(
  path: MusicAudioPathKind,
): { text: string; tone: 'emerald' | 'gold' | 'muted' } {
  switch (path) {
    case 'native_engine':
      return { text: '原生硬件引擎', tone: 'emerald' };
    case 'web_dsp_local_offline':
      return { text: 'Web DSP · 本机离线', tone: 'emerald' };
    case 'web_dsp_local_proxy':
      return { text: 'Web DSP · 本地零流量代理', tone: 'gold' };
    case 'web_dsp_direct':
      return { text: 'Web DSP · 直连', tone: 'gold' };
    case 'web_dsp_server_proxy':
      return { text: 'Web DSP · 同源流', tone: 'gold' };
    default:
      return { text: '纯净直出 (Bypass)', tone: 'muted' };
  }
}

function formatFreqShort(hz: number): string {
  if (hz >= 1000) return `${Number((hz / 1000).toFixed(hz >= 10000 ? 1 : 2))}k`;
  return `${Math.round(hz)}`;
}

export function MusicSoundPanel() {
  const {
    soundPanelOpen,
    closeSoundPanel,
    dspConfig,
    customHeadphones,
    deviceBindings,
    autoSwitchNotice,
    updateDspConfig,
    selectDspPreset,
    selectHeadphoneProfile,
    importAutoEqProfile,
    deleteCustomHeadphone,
    toggleDspEnabled,
    resetDspEq,
    preferredQuality,
    setPreferredQuality,
    resolved,
    audioPath,
    outputDeviceInfo,
    nativeEngineAvailable,
    useNativeEngine,
    setUseNativeEngine,
    getSpectrumBins,
  } = useMusicPlayer();

  const [spectrumLevels, setSpectrumLevels] = useState<number[]>(() => new Array(24).fill(0));
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importName, setImportName] = useState('');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  const rafRef = useRef<number | null>(null);
  const binsRef = useRef<Uint8Array<ArrayBuffer> | null>(null);

  const effectiveBands = useMemo(() => computeEffectiveBands(dspConfig), [dspConfig]);
  const activeHeadphone = useMemo(
    () => findHeadphoneProfile(dspConfig.headphoneProfileId, customHeadphones),
    [customHeadphones, dspConfig.headphoneProfileId],
  );
  const activePeqFilters = useMemo(
    () => computeEffectivePeqFilters(dspConfig, customHeadphones),
    [customHeadphones, dspConfig],
  );
  const effectivePreampDb = useMemo(
    () => computeEffectivePreampDb(dspConfig, effectiveBands, activePeqFilters),
    [activePeqFilters, dspConfig, effectiveBands],
  );
  const dspActive = useMemo(
    () => isDspProcessingActive(dspConfig, customHeadphones),
    [customHeadphones, dspConfig],
  );

  const allHeadphones = useMemo(
    () => getAllHeadphoneProfiles(customHeadphones),
    [customHeadphones],
  );
  const pinnedHeadphones = useMemo(() => {
    const builtins = BUILTIN_HEADPHONE_PROFILES.filter(p => p.pinned);
    return [...customHeadphones.slice(0, 3), ...builtins];
  }, [customHeadphones]);

  const filteredHeadphones = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return allHeadphones;
    return allHeadphones.filter(p =>
      `${p.brand} ${p.model} ${p.variant ?? ''} ${p.source}`.toLowerCase().includes(q),
    );
  }, [allHeadphones, modelQuery]);

  // 纯数学计算 SVG 双频响曲线（琥珀实线 = 最终合成，翡翠虚线 = 耳机 PEQ 单独校准曲线）
  const { curvePath, areaPath, peqCurvePath } = useMemo(() => {
    const width = 600;
    const height = 104;
    const midY = height / 2;
    const toPath = (pts: Array<{ freq: number; db: number }>) =>
      pts
        .map((p, i) => {
          const x = (i / (pts.length - 1)) * width;
          const y = Math.max(4, Math.min(height - 4, midY - (p.db / 16) * (midY - 8)));
          return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');

    const combinedPts = computeEqFrequencyResponse(effectiveBands, 48000, 64, activePeqFilters);
    const d = toPath(combinedPts);
    const area = `${d} L${width},${midY} L0,${midY} Z`;

    const peqOnly =
      activePeqFilters.length > 0
        ? toPath(computeEqFrequencyResponse([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 48000, 64, activePeqFilters))
        : '';

    return { curvePath: d, areaPath: area, peqCurvePath: peqOnly };
  }, [activePeqFilters, effectiveBands]);

  // ESC 关闭面板
  useEffect(() => {
    if (!soundPanelOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSoundPanel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [closeSoundPanel, soundPanelOpen]);

  // 仅在面板打开且 Web DSP 运行时轻量采样频谱（~24fps，低功耗）
  useEffect(() => {
    if (!soundPanelOpen || !dspActive || audioPath === 'native_engine' || audioPath === 'bypass') {
      setSpectrumLevels(prev => (prev.some(v => v > 0) ? new Array(24).fill(0) : prev));
      return;
    }
    if (!binsRef.current) {
      binsRef.current = new Uint8Array(new ArrayBuffer(64));
    }
    let lastDraw = 0;
    const tick = (ts: number) => {
      if (ts - lastDraw >= 42) {
        lastDraw = ts;
        const ok = getSpectrumBins(binsRef.current!);
        if (ok) {
          const src = binsRef.current!;
          const next = new Array<number>(24);
          for (let i = 0; i < 24; i++) {
            const idx = Math.min(src.length - 1, Math.floor(Math.pow(i / 23, 1.35) * 44) + 1);
            next[i] = src[idx] / 255;
          }
          setSpectrumLevels(next);
        }
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [audioPath, dspActive, getSpectrumBins, soundPanelOpen]);

  if (!soundPanelOpen) return null;

  const specText = formatMusicAudioSpec(resolved?.spec);
  const pathMeta = audioPathLabel(audioPath);
  const isHiRes = Boolean(resolved?.spec?.isHiRes || resolved?.actualQuality === 'Hi-Res');
  const isLossless = isHiRes || resolved?.format === 'FLAC' || resolved?.actualQuality === 'FLAC';
  const currentDeviceKey = normalizeOutputDeviceKey(outputDeviceInfo?.outputDevice);
  const savedBindingCount = Object.keys(deviceBindings).length;
  const currentDeviceBinding = currentDeviceKey ? deviceBindings[currentDeviceKey] : undefined;

  const handleBandChange = (idx: number, val: number) => {
    const nextBands = dspConfig.bands.slice();
    nextBands[idx] = val;
    updateDspConfig({
      enabled: true,
      presetId: 'custom',
      bands: nextBands,
    });
  };

  const handleImportSubmit = () => {
    setImportError(null);
    const res = importAutoEqProfile(importText, importName);
    if (!res.ok) {
      setImportError(res.error || '解析失败');
      return;
    }
    setImportName('');
    setImportText('');
    setImportOpen(false);
    setModelPickerOpen(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="音质与音效工作台"
      onClick={e => {
        if (e.target === e.currentTarget) closeSoundPanel();
      }}
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
    >
      <div className="flex max-h-[88dvh] w-full max-w-[740px] flex-col overflow-hidden rounded-t-2xl border border-white/10 bg-[#101218] text-[#ededf0] shadow-[0_24px_80px_rgba(0,0,0,0.72)] sm:rounded-2xl">
        {/* 顶栏：标题 + A/B 对比开关 + 关闭 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/8 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#d9a441]/15 text-[#d9a441]">
              <Sliders className="h-4 w-4" strokeWidth={1.7} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[#ededf0]">音质与音效工作台</h3>
                <span
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    pathMeta.tone === 'emerald'
                      ? 'bg-[#4cc38a]/15 text-[#4cc38a]'
                      : pathMeta.tone === 'gold'
                        ? 'bg-[#d9a441]/15 text-[#d9a441]'
                        : 'bg-white/8 text-[#9b9fa8]'
                  }`}
                >
                  {pathMeta.text}
                </span>
              </div>
              <p className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#6c707a]">
                {resolved
                  ? [
                      resolved.actualQuality,
                      resolved.format,
                      specText,
                      outputDeviceInfo?.outputDevice,
                      outputDeviceInfo?.sampleRate
                        ? `输出 ${Number((outputDeviceInfo.sampleRate / 1000).toFixed(1))}kHz`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : '等待音频流载入'}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleDspEnabled}
              title="一键 A/B 对比：关闭后立即切回无染色原声直出"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                dspConfig.enabled
                  ? 'border-[#d9a441]/45 bg-[#d9a441]/16 text-[#d9a441]'
                  : 'border-white/10 bg-white/5 text-[#9b9fa8] hover:text-[#ededf0]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>{dspConfig.enabled ? '音效已开启' : '原声对比 (关)'}</span>
            </button>
            <button
              type="button"
              onClick={closeSoundPanel}
              aria-label="关闭音效面板"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/8 hover:text-[#ededf0]"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* 主内容区（可滚动） */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {autoSwitchNotice && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#4cc38a]/30 bg-[#4cc38a]/10 px-3 py-2 text-xs text-[#4cc38a]">
              <span>{autoSwitchNotice}</span>
            </div>
          )}

          {/* 1. 音质偏好档位 + 真实规格卡片 */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#9b9fa8]">
                <AudioWaveform className="h-3.5 w-3.5 text-[#d9a441]" strokeWidth={1.6} />
                <span>目标音质偏好（切换后立即对当前曲目生效）</span>
              </div>
              {resolved && (
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    isHiRes ? 'text-[#d9a441]' : isLossless ? 'text-[#4cc38a]' : 'text-[#9b9fa8]'
                  }`}
                >
                  当前：{resolved.actualQuality}
                  {specText ? ` · ${specText}` : ''}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {QUALITY_CHOICES.map(q => {
                const active = preferredQuality === q.id;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => void setPreferredQuality(q.id)}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-[#d9a441] bg-[#d9a441]/12 text-[#ededf0]'
                        : 'border-white/8 bg-[#151822] text-[#9b9fa8] hover:border-white/16 hover:text-[#ededf0]'
                    }`}
                  >
                    <div className="text-xs font-semibold">{q.label}</div>
                    <div className="mt-0.5 font-mono text-[10px] opacity-75">{q.sub}</div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. 真 PEQ 耳机型号校准（AutoEQ）+ 按设备自动记忆 */}
          <section className="space-y-3 rounded-xl border border-white/8 bg-[#13161f] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#ededf0]">
                <Headphones className="h-3.5 w-3.5 text-[#4cc38a]" strokeWidth={1.6} />
                <span>耳机型号 PEQ 参量校准 (AutoEQ)</span>
                {activeHeadphone && (
                  <span className="rounded bg-[#4cc38a]/14 px-1.5 py-0.5 font-mono text-[10px] text-[#4cc38a]">
                    {activePeqFilters.length} 段 PEQ
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    updateDspConfig({
                      autoSwitchByOutputDevice: !dspConfig.autoSwitchByOutputDevice,
                    })
                  }
                  title="连上 AirPods Pro / 插上小尾巴 IE 200 / 切回扬声器时，自动记忆并恢复对应耳机校准"
                  className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
                    dspConfig.autoSwitchByOutputDevice
                      ? 'border-[#4cc38a]/35 bg-[#4cc38a]/12 text-[#4cc38a]'
                      : 'border-white/10 bg-white/5 text-[#6c707a]'
                  }`}
                >
                  {dspConfig.autoSwitchByOutputDevice
                    ? `按设备自动切换：开${savedBindingCount > 0 ? ` (${savedBindingCount})` : ''}`
                    : '按设备自动切换：关'}
                </button>
                <button
                  type="button"
                  onClick={() => setModelPickerOpen(v => !v)}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-[#9b9fa8] transition-colors hover:border-white/20 hover:text-[#ededf0]"
                >
                  <span>更多型号 / 导入</span>
                  {modelPickerOpen ? (
                    <ChevronUp className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              </div>
            </div>

            {/* 常用置顶快捷耳机胶囊 */}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => selectHeadphoneProfile('none')}
                className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                  dspConfig.headphoneProfileId === 'none'
                    ? 'border-[#d9a441] bg-[#d9a441]/14 text-[#ededf0]'
                    : 'border-white/8 bg-[#181c27] text-[#9b9fa8] hover:border-white/16 hover:text-[#ededf0]'
                }`}
              >
                关闭型号校准
              </button>
              {pinnedHeadphones.map(hp => {
                const active = dspConfig.headphoneProfileId === hp.id;
                return (
                  <button
                    key={hp.id}
                    type="button"
                    onClick={() => selectHeadphoneProfile(hp.id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                      active
                        ? 'border-[#4cc38a] bg-[#4cc38a]/14 text-[#ededf0]'
                        : 'border-white/8 bg-[#181c27] text-[#9b9fa8] hover:border-white/16 hover:text-[#ededf0]'
                    }`}
                  >
                    {formatHeadphoneLabel(hp)}
                  </button>
                );
              })}
              {activeHeadphone && !pinnedHeadphones.some(p => p.id === activeHeadphone.id) && (
                <button
                  type="button"
                  onClick={() => selectHeadphoneProfile(activeHeadphone.id)}
                  className="rounded-lg border border-[#4cc38a] bg-[#4cc38a]/14 px-2.5 py-1.5 text-xs text-[#ededf0]"
                >
                  {formatHeadphoneLabel(activeHeadphone)}
                </button>
              )}
            </div>

            {/* 当前激活耳机的 PEQ 细节 + 校准强度滑块 */}
            {activeHeadphone && (
              <div className="space-y-2.5 rounded-lg border border-white/6 bg-[#0d1017] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-[#ededf0]">
                    {formatHeadphoneLabel(activeHeadphone)}
                    <span className="ml-2 text-[#6c707a]">{activeHeadphone.source}</span>
                  </span>
                  {outputDeviceInfo?.outputDevice && currentDeviceBinding && (
                    <span className="font-mono text-[10px] text-[#4cc38a]">
                      已绑定当前设备：{outputDeviceInfo.outputDevice}
                    </span>
                  )}
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#9b9fa8]">校准强度（默认 100%，可轻调保留原耳机韵味）</span>
                    <span className="font-mono tabular-nums text-[#4cc38a]">
                      {Math.round(dspConfig.headphoneIntensity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={1.25}
                    step={0.05}
                    value={dspConfig.headphoneIntensity}
                    onChange={e =>
                      updateDspConfig({
                        enabled: true,
                        headphoneIntensity: Number(e.target.value),
                      })
                    }
                    className="h-1.5 w-full cursor-pointer accent-[#4cc38a]"
                  />
                </label>

                <div className="flex flex-wrap gap-1">
                  {activePeqFilters.map((f, idx) => (
                    <span
                      key={`${f.freq}-${idx}`}
                      className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#9b9fa8]"
                    >
                      {formatFreqShort(f.freq)}Hz{' '}
                      <span className={f.gainDb >= 0 ? 'text-[#4cc38a]' : 'text-[#d9a441]'}>
                        {f.gainDb >= 0 ? `+${f.gainDb}` : f.gainDb}dB
                      </span>
                      <span className="ml-1 opacity-60">Q{f.q}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* 展开：完整型号搜索 + AutoEQ ParametricEQ 文本导入 */}
            {modelPickerOpen && (
              <div className="space-y-3 border-t border-white/8 pt-3">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6c707a]" />
                    <input
                      type="text"
                      value={modelQuery}
                      onChange={e => setModelQuery(e.target.value)}
                      placeholder="搜索耳机型号，如 IE 200 / AirPods / XM5 / HD600..."
                      className="h-8 w-full rounded-lg border border-white/10 bg-[#0d1017] pl-8 pr-3 text-xs text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setImportOpen(v => !v)}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[#4cc38a]/35 bg-[#4cc38a]/12 px-2.5 text-xs font-medium text-[#4cc38a] transition-colors hover:bg-[#4cc38a]/20"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>导入 AutoEQ</span>
                  </button>
                </div>

                {importOpen && (
                  <div className="space-y-2 rounded-lg border border-[#4cc38a]/25 bg-[#0d1017] p-3">
                    <div className="text-[11px] text-[#9b9fa8]">
                      从 <span className="font-mono text-[#ededf0]">autoeq.app</span> 导出 Equalizer APO ParametricEQ 文本后直接粘贴：
                    </div>
                    <input
                      type="text"
                      value={importName}
                      onChange={e => setImportName(e.target.value)}
                      placeholder="型号名称（例如：Sennheiser IE 200 自调）"
                      className="h-8 w-full rounded-md border border-white/10 bg-[#13161f] px-2.5 text-xs text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                    />
                    <textarea
                      rows={4}
                      value={importText}
                      onChange={e => setImportText(e.target.value)}
                      placeholder={'Preamp: -4.2 dB\nFilter 1: ON LSC Fc 85 Hz Gain 4.2 dB Q 0.71\nFilter 2: ON PK Fc 5850 Hz Gain -4.2 dB Q 4.20'}
                      className="w-full rounded-md border border-white/10 bg-[#13161f] p-2 font-mono text-[11px] text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/25 focus:outline-none"
                    />
                    {importError && <p className="text-[11px] text-[#e5484d]">{importError}</p>}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setImportOpen(false);
                          setImportError(null);
                        }}
                        className="rounded-md px-2.5 py-1 text-xs text-[#9b9fa8] hover:bg-white/6"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={!importText.trim()}
                        onClick={handleImportSubmit}
                        className="rounded-md bg-[#4cc38a] px-3 py-1 text-xs font-medium text-[#0b0c10] disabled:opacity-40"
                      >
                        解析并应用
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                  {filteredHeadphones.map(hp => {
                    const active = dspConfig.headphoneProfileId === hp.id;
                    return (
                      <div
                        key={hp.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                          active
                            ? 'border-[#4cc38a] bg-[#4cc38a]/12'
                            : 'border-white/8 bg-[#171b26] hover:border-white/16'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            selectHeadphoneProfile(hp.id);
                            setModelPickerOpen(false);
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-xs font-medium text-[#ededf0]">
                            {formatHeadphoneLabel(hp)}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-[#6c707a]">
                            {hp.filters.length} 段 PEQ · {hp.source}
                          </div>
                        </button>
                        {hp.isCustom && (
                          <button
                            type="button"
                            title="删除自定义配置"
                            onClick={() => deleteCustomHeadphone(hp.id)}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#6c707a] hover:bg-white/8 hover:text-[#e5484d]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* 3. 场景音效预设网格 */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#9b9fa8]">场景音效预设</span>
              <span className="font-mono text-[11px] tabular-nums text-[#6c707a]">
                自动净空 {effectivePreampDb >= 0 ? `+${effectivePreampDb}` : effectivePreampDb} dB
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {MUSIC_DSP_PRESETS.map(preset => {
                const isSelected =
                  (preset.id === 'original' && !dspActive) ||
                  (dspConfig.enabled && dspConfig.presetId === preset.id);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => selectDspPreset(preset.id)}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? 'border-[#d9a441] bg-[#1d202b] text-[#ededf0]'
                        : 'border-white/8 bg-[#151822] text-[#9b9fa8] hover:border-white/16 hover:text-[#ededf0]'
                    }`}
                  >
                    <div className="text-xs font-medium">{preset.label}</div>
                    <div className="mt-0.5 truncate text-[10px] text-[#6c707a]">
                      {preset.tagline}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 4. 实时双频响曲线 + 10 段参量均衡器 */}
          <section className="rounded-xl border border-white/8 bg-[#13161f] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[#ededf0]">10 段参量均衡器</span>
                {activeHeadphone && (
                  <span className="rounded bg-[#4cc38a]/12 px-1.5 py-0.5 text-[10px] text-[#4cc38a]">
                    已叠加 {activeHeadphone.model} PEQ
                  </span>
                )}
                {dspConfig.deviceProfileId !== 'none' && (
                  <span className="rounded bg-[#d9a441]/12 px-1.5 py-0.5 text-[10px] text-[#d9a441]">
                    已叠加音箱/形态补偿
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={resetDspEq}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <RotateCcw className="h-3 w-3" strokeWidth={1.6} />
                <span>归零 EQ</span>
              </button>
            </div>

            {/* 频响曲线 + 背景实时频谱 */}
            <div className="relative mb-4 h-[104px] w-full overflow-hidden rounded-lg border border-white/6 bg-[#0c0e14]">
              <div className="pointer-events-none absolute inset-x-2 bottom-0 flex h-full items-end gap-1 opacity-30">
                {spectrumLevels.map((lv, idx) => (
                  <div
                    key={idx}
                    className="flex-1 rounded-t bg-gradient-to-t from-[#d9a441]/55 to-[#4cc38a]/30 transition-[height] duration-75"
                    style={{ height: `${Math.max(2, Math.round(lv * 88))}%` }}
                  />
                ))}
              </div>
              <svg
                viewBox="0 0 600 104"
                preserveAspectRatio="none"
                className="relative h-full w-full"
              >
                <defs>
                  <linearGradient id="cbEqAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#d9a441" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="#d9a441" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                <line x1="0" y1="22" x2="600" y2="22" stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
                <line x1="0" y1="52" x2="600" y2="52" stroke="rgba(255,255,255,0.12)" />
                <line x1="0" y1="82" x2="600" y2="82" stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
                {peqCurvePath && (
                  <path
                    d={peqCurvePath}
                    fill="none"
                    stroke="#4cc38a"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                    opacity={dspConfig.enabled ? 0.85 : 0.25}
                  />
                )}
                <path
                  d={areaPath}
                  fill="url(#cbEqAreaGrad)"
                  opacity={dspConfig.enabled ? 1 : 0.25}
                />
                <path
                  d={curvePath}
                  fill="none"
                  stroke={dspConfig.enabled ? '#d9a441' : '#6c707a'}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <div className="pointer-events-none absolute left-2 top-1 font-mono text-[9px] text-[#6c707a]">
                +12dB
              </div>
              <div className="pointer-events-none absolute bottom-1 left-2 font-mono text-[9px] text-[#6c707a]">
                -12dB
              </div>
              {peqCurvePath && (
                <div className="pointer-events-none absolute right-2 top-1 flex items-center gap-2 font-mono text-[9px] text-[#9b9fa8]">
                  <span className="text-[#d9a441]">— 合成</span>
                  <span className="text-[#4cc38a]">--- 耳机 PEQ</span>
                </div>
              )}
            </div>

            {/* 10 段滑块 */}
            <div className="grid grid-cols-10 gap-1 sm:gap-2">
              {MUSIC_EQ_BANDS.map((freq, idx) => {
                const db = dspConfig.bands[idx] ?? 0;
                return (
                  <div key={freq} className="flex flex-col items-center gap-1.5">
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        Math.abs(db) >= 0.1 ? 'text-[#d9a441]' : 'text-[#6c707a]'
                      }`}
                    >
                      {db > 0 ? `+${db}` : db}
                    </span>
                    <div className="flex h-28 items-center justify-center">
                      <input
                        type="range"
                        aria-label={`${MUSIC_EQ_BAND_LABELS[idx]}Hz 增益`}
                        min={-12}
                        max={12}
                        step={0.5}
                        value={db}
                        onChange={e => handleBandChange(idx, Number(e.target.value))}
                        className="h-1.5 w-24 -rotate-90 cursor-pointer accent-[#d9a441]"
                      />
                    </div>
                    <span className="font-mono text-[10px] text-[#9b9fa8]">
                      {MUSIC_EQ_BAND_LABELS[idx]}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 5. 通用扬声器 / 形态补偿（未选具体耳机型号时使用） */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#9b9fa8]">
              <span>通用形态补偿（音箱 / 电视等非特定型号设备）</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {MUSIC_DEVICE_PROFILES.map(dev => {
                const active = dspConfig.deviceProfileId === dev.id;
                return (
                  <button
                    key={dev.id}
                    type="button"
                    title={dev.desc}
                    onClick={() =>
                      updateDspConfig({
                        deviceProfileId: dev.id,
                        ...(dev.id !== 'none'
                          ? { enabled: true, headphoneProfileId: 'none' }
                          : {}),
                      })
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                      active
                        ? 'border-[#d9a441] bg-[#d9a441]/14 text-[#ededf0]'
                        : 'border-white/8 bg-[#151822] text-[#9b9fa8] hover:border-white/16 hover:text-[#ededf0]'
                    }`}
                  >
                    {dev.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 6. 声场、空间混响与氛围调节 */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-white/8 bg-[#13161f] p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#ededf0]">
                <Waves className="h-3.5 w-3.5 text-[#d9a441]" strokeWidth={1.6} />
                <span>声场与听感氛围</span>
              </div>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#9b9fa8]">立体声声场宽度 (Mid-Side)</span>
                  <span className="font-mono tabular-nums text-[#ededf0]">
                    {Math.round(dspConfig.stereoWidth * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.6}
                  step={0.05}
                  value={dspConfig.stereoWidth}
                  onChange={e =>
                    updateDspConfig({ enabled: true, stereoWidth: Number(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#d9a441]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#9b9fa8]">耳机交叉馈送 (减缓头中效应)</span>
                  <span className="font-mono tabular-nums text-[#ededf0]">
                    {Math.round(dspConfig.crossfeed * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={dspConfig.crossfeed}
                  onChange={e =>
                    updateDspConfig({ enabled: true, crossfeed: Number(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#d9a441]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#9b9fa8]">黑胶 / 电子管温暖度</span>
                  <span className="font-mono tabular-nums text-[#ededf0]">
                    {Math.round(dspConfig.tubeWarmth * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={dspConfig.tubeWarmth}
                  onChange={e =>
                    updateDspConfig({ enabled: true, tubeWarmth: Number(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#d9a441]"
                />
              </label>
            </div>

            <div className="space-y-3 rounded-xl border border-white/8 bg-[#13161f] p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#ededf0]">
                <Volume2 className="h-3.5 w-3.5 text-[#d9a441]" strokeWidth={1.6} />
                <span>空间混响与切歌衔接</span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {MUSIC_REVERB_PRESETS.map(rv => {
                  const active = dspConfig.reverbPreset === rv.id;
                  return (
                    <button
                      key={rv.id}
                      type="button"
                      onClick={() =>
                        updateDspConfig({
                          reverbPreset: rv.id,
                          reverbWet:
                            rv.id === 'off'
                              ? 0
                              : dspConfig.reverbWet > 0.02
                                ? dspConfig.reverbWet
                                : 0.16,
                          ...(rv.id !== 'off' ? { enabled: true } : {}),
                        })
                      }
                      className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                        active
                          ? 'border-[#d9a441] bg-[#d9a441]/15 text-[#ededf0]'
                          : 'border-white/8 bg-[#181c27] text-[#9b9fa8] hover:text-[#ededf0]'
                      }`}
                    >
                      {rv.label}
                    </button>
                  );
                })}
              </div>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#9b9fa8]">空间混响强度</span>
                  <span className="font-mono tabular-nums text-[#ededf0]">
                    {Math.round(dspConfig.reverbWet * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.45}
                  step={0.01}
                  disabled={dspConfig.reverbPreset === 'off'}
                  value={dspConfig.reverbWet}
                  onChange={e =>
                    updateDspConfig({ enabled: true, reverbWet: Number(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#d9a441] disabled:opacity-40"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#9b9fa8]">切歌交叉淡化 (Crossfade)</span>
                  <span className="font-mono tabular-nums text-[#ededf0]">
                    {dspConfig.crossfadeSec > 0 ? `${dspConfig.crossfadeSec} 秒` : '关闭'}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={6}
                  step={1}
                  value={dspConfig.crossfadeSec}
                  onChange={e => {
                    const sec = Number(e.target.value);
                    updateDspConfig({
                      crossfadeSec: sec,
                      ...(sec > 0 ? { enabled: true } : {}),
                    });
                  }}
                  className="h-1.5 w-full cursor-pointer accent-[#d9a441]"
                />
              </label>
            </div>
          </section>

          {/* 7. 音质保护与引擎开关 */}
          <section className="flex flex-wrap items-center gap-2 rounded-xl border border-white/8 bg-[#13161f] p-3.5">
            <button
              type="button"
              onClick={() => updateDspConfig({ preampAuto: !dspConfig.preampAuto })}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                dspConfig.preampAuto
                  ? 'border-[#4cc38a]/40 bg-[#4cc38a]/12 text-[#4cc38a]'
                  : 'border-white/10 bg-white/5 text-[#9b9fa8]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>自动净空防削波</span>
            </button>

            <button
              type="button"
              onClick={() => updateDspConfig({ limiterEnabled: !dspConfig.limiterEnabled })}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                dspConfig.limiterEnabled
                  ? 'border-[#4cc38a]/40 bg-[#4cc38a]/12 text-[#4cc38a]'
                  : 'border-white/10 bg-white/5 text-[#9b9fa8]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>真峰值限幅器</span>
            </button>

            <button
              type="button"
              onClick={() =>
                updateDspConfig({
                  loudnessNormalize: !dspConfig.loudnessNormalize,
                  ...(!dspConfig.loudnessNormalize ? { enabled: true } : {}),
                })
              }
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                dspConfig.loudnessNormalize
                  ? 'border-[#d9a441]/45 bg-[#d9a441]/15 text-[#d9a441]'
                  : 'border-white/10 bg-white/5 text-[#9b9fa8]'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>智能响度平衡</span>
            </button>

            {nativeEngineAvailable && (
              <button
                type="button"
                onClick={() => setUseNativeEngine(!useNativeEngine)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                  useNativeEngine
                    ? 'border-[#4cc38a]/45 bg-[#4cc38a]/14 text-[#4cc38a]'
                    : 'border-white/10 bg-white/5 text-[#9b9fa8]'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>{useNativeEngine ? '原生硬件引擎：开' : '原生硬件引擎：关'}</span>
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
