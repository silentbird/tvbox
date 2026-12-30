import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  ArrowLeft, ArrowRight, Blend, BookOpen, Columns2, FlipHorizontal2, GalleryHorizontal, Layers, Maximize, Minus,
  MoveHorizontal, Plus, RotateCcw, ScanEye, ScrollText, Slash, SquareStack, Sun, SunDim, Trash2, Upload, ZoomIn,
  type LucideIcon,
} from 'lucide-react';
import type {
  CleanupRule, ColumnMode, ComicBg, ComicFilter, ComicMode, ComicSpine, ComicTurnMode,
  MarginPreset, NovelMode, OpenCCMode, ReaderTheme, TapZonePreset,
} from '../../../server/shared/reading';
import { BUILTIN_FONTS, ensureFontLoaded, resolveFontFamilySync, type CustomFontMeta } from '../../lib/readerFonts';
import { TXT_SPLIT_PRESETS } from '../../lib/readerText';
import {
  DEFAULT_NOVEL_TYPOGRAPHY, LINE_SPACING_PRESETS, matchNovelPreset, NOVEL_TYPOGRAPHY_PRESETS,
  PAGE_WIDTH_PRESETS, THEME_PALETTE, type ReaderPrefs,
} from './readerPrefs';

export { fonts } from '../../lib/readerFonts';
export { loadPrefs, type ReaderPrefs } from './readerPrefs';

function Choices<T extends string>({ label, value, options, select }: {
  label: string; value: T; options: [T, string, LucideIcon?][]; select: (choice: T) => void;
}) {
  return <div role="group" aria-label={label} className="rd-choices">
    {options.map(([key, text, Icon]) => (
      <button type="button" key={key} aria-pressed={key === value} onClick={() => select(key)}>
        {Icon && <Icon size={18} />}{text}
      </button>
    ))}
  </div>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <div className="rd-toggle-row">
    <span>{label}</span>
    <button type="button" role="switch" aria-label={label} aria-checked={checked} className="rd-switch" onClick={() => onChange(!checked)}>
      {checked ? '已开启' : '关闭'}
    </button>
  </div>;
}

function LineSpacingGlyph({ level }: { level: number }) {
  const ys = level === 0 ? [5, 9, 13] : level === 1 ? [4, 9, 14] : level === 2 ? [3, 9, 15] : [2, 9, 16];
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      {ys.map((y, i) => (
        <line key={i} x1="2.5" y1={y} x2={i === 2 ? 12.5 : 15.5} y2={y} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      ))}
    </svg>
  );
}

function StepperSlider({
  label, ariaLabel, value, min, max, step, display, onChange,
  minusContent, plusContent, minusLabel, plusLabel,
}: {
  label?: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (next: number) => void;
  minusContent?: ReactNode;
  plusContent?: ReactNode;
  minusLabel: string;
  plusLabel: string;
}) {
  const precision = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const round = (n: number) => Number(Math.max(min, Math.min(max, n)).toFixed(precision));
  return (
    <div className="rd-stepper-row">
      {label && <span className="rd-stepper-label">{label}</span>}
      <button type="button" className="rd-step-btn" aria-label={minusLabel} disabled={value <= min + 1e-6}
        onClick={() => onChange(round(value - step))}>{minusContent ?? <Minus size={15} />}</button>
      <input aria-label={ariaLabel} type="range" min={min} max={max} step={step} value={value}
        onChange={e => onChange(round(+e.target.value))} />
      <button type="button" className="rd-step-btn" aria-label={plusLabel} disabled={value >= max - 1e-6}
        onClick={() => onChange(round(value + step))}>{plusContent ?? <Plus size={15} />}</button>
      <output>{display}</output>
    </div>
  );
}

export function ReaderSettings({ open, ...props }: { open: boolean } & ComponentProps<typeof SettingsPanel>) {
  const shade = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  useLayoutEffect(() => {
    if (open) return setMounted(true);
    // 关闭时立即交还操作权，静态模式下无需等待退场。
    const exit = shade.current?.getAnimations?.()[0];
    if (!exit) return setMounted(false);
    exit.onfinish = exit.oncancel = () => setMounted(false);
    return () => { exit.onfinish = exit.oncancel = null; };
  }, [open]);
  if (!open && !mounted) return null;
  return <div ref={shade} className="rd-setting-shade" inert={!open}
    onClick={event => { if (event.currentTarget === event.target) props.close(); }}>
    <SettingsPanel {...props} />
  </div>;
}

function SettingsPanel({
  prefs, change, comic, effectiveTheme, fontFamily, initialTab = 'layout', sourceSelector, credits, canSpread = false,
  richEbook = false, isTxt = false, zoom, magnify, close,
  customFonts = [], fontError = '', onUploadFont, onDeleteFont, onApplyTxtRule,
}: {
  prefs: ReaderPrefs;
  change: (value: Partial<ReaderPrefs>) => void;
  comic: boolean;
  effectiveTheme?: ReaderTheme;
  fontFamily?: string;
  initialTab?: 'layout' | 'visual' | 'tools';
  sourceSelector?: ReactNode;
  credits?: ReactNode;
  canSpread?: boolean;
  richEbook?: boolean;
  isTxt?: boolean;
  zoom: number;
  magnify: (value: number) => void;
  close: () => void;
  customFonts?: CustomFontMeta[];
  fontError?: string;
  onUploadFont?: (file: File) => void;
  onDeleteFont?: (id: string) => void;
  onApplyTxtRule?: (rule: string) => void;
}) {
  const [tab, setTab] = useState<'layout' | 'visual' | 'tools'>(initialTab);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  useEffect(() => {
    if (comic) return;
    for (const f of BUILTIN_FONTS) {
      if (f.stylesheet) void ensureFontLoaded(f.id);
    }
  }, [comic]);
  const fontInput = useRef<HTMLInputElement>(null);
  const [ruleName, setRuleName] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleReplace, setRuleReplace] = useState('');
  const [ruleRegex, setRuleRegex] = useState(false);
  const [customTxtRegex, setCustomTxtRegex] = useState(() =>
    prefs.txtRule.startsWith('custom:') ? prefs.txtRule.slice(7) : '');

  function addCleanupRule() {
    const pattern = rulePattern.trim();
    if (!pattern) return;
    const rule: CleanupRule = {
      id: 'user-' + Date.now().toString(36),
      name: ruleName.trim() || pattern.slice(0, 18),
      pattern,
      replacement: ruleReplace,
      isRegex: ruleRegex,
      enabled: true,
    };
    change({ cleanupRules: [...prefs.cleanupRules, rule], cleanupEnabled: true });
    setRuleName('');
    setRulePattern('');
    setRuleReplace('');
  }

  function toggleRule(id: string) {
    change({
      cleanupRules: prefs.cleanupRules.map(r => r.id === id ? { ...r, enabled: !r.enabled } : r),
    });
  }

  function deleteRule(id: string) {
    change({
      cleanupRules: prefs.cleanupRules.filter(r => r.id !== id),
    });
  }

  const novelModeOptions: [NovelMode, string, LucideIcon][] = richEbook
    ? [['slide', '翻页', GalleryHorizontal], ['flip', '仿真', BookOpen], ['scroll', '滚动', ScrollText], ['none', '无动画', Slash]]
    : [['scroll', '滚动', ScrollText], ['slide', '滑动', GalleryHorizontal], ['cover', '覆盖', Layers],
      ['flip', '仿真', BookOpen], ['none', '无动画', Slash]];

  const activeNovelMode: NovelMode = richEbook && prefs.novelMode === 'cover'
    ? 'slide'
    : prefs.novelMode;

  const comicTab: 'layout' | 'visual' = tab === 'visual' ? 'visual' : 'layout';
  const backgrounds: [ComicBg, string][] = [['black', 'OLED 纯黑'], ['night', '暗夜灰'], ['paper', '实体暖纸']];
  const activePreset = matchNovelPreset(prefs);
  const previewTheme = THEME_PALETTE[effectiveTheme ?? prefs.theme] || THEME_PALETTE.night;
  const activeFontLabel = BUILTIN_FONTS.find(f => f.id === prefs.font)?.label
    || customFonts.find(f => f.id === prefs.font)?.name
    || '书宋';
  const previewFontFamily = fontFamily || resolveFontFamilySync(prefs.font);
  const weightValue = String(prefs.fontWeight <= 350 ? 300 : prefs.fontWeight <= 450 ? 400 : prefs.fontWeight <= 550 ? 500 : 600);
  const themeSwatches = (
    <div className="rd-theme-swatches" role="group" aria-label="主题">
      {(Object.keys(THEME_PALETTE) as ReaderTheme[]).map(t => (
        <button type="button" key={t} aria-pressed={!prefs.followSystem && prefs.theme === t}
          style={{ background: THEME_PALETTE[t].paper, color: THEME_PALETTE[t].ink }}
          onClick={() => change({ theme: t, followSystem: false, ...(t === 'eink' ? { novelMode: 'none' } : {}) })}>
          {THEME_PALETTE[t].label}
        </button>
      ))}
    </div>
  );

  return (
    <section className="rd-settings" aria-label="阅读设置">
      <div><b>阅读设置</b><button type="button" aria-label="关闭设置" onClick={close}>完成</button></div>
      {comic ? <>
        <Choices<'layout' | 'visual'> label="设置分组" value={comicTab} select={setTab}
          options={[['layout', '排版分镜'], ['visual', '画质操控']]} />

        {comicTab === 'layout' && <>
          <h3>画面版式</h3>
          <Choices<ComicMode> label="漫画模式" value={prefs.comicMode === 'scroll' ? 'auto' : prefs.comicMode}
            select={comicMode => change({ comicMode })}
            options={[['auto', '自适应', Maximize], ['spread', '双页', Columns2], ['page', '单页', BookOpen],
              ['panel', '分镜', ScanEye]]} />
          <h3>滚动与翻页模式</h3>
          <Choices<ComicTurnMode> label="漫画翻页模式" value={prefs.comicTurn}
            select={comicTurn => change({ comicTurn })}
            options={[
              ['curl', '仿真卷页', BookOpen],
              ['ribbon', '横向连滚', MoveHorizontal],
              ['slide', '左右平移', GalleryHorizontal],
              ['cover', '覆盖滑页', Layers],
              ['depth', '景深层叠', SquareStack],
              ['book3d', '3D 折页', FlipHorizontal2],
              ['fade', '柔光叠化', Blend],
              ['none', '无动画', Slash],
            ]} />
          {prefs.comicMode === 'panel' && (
            <p className="rd-mode-hint">当前为逐格分镜导读，切换至自适应 / 双页 / 单页后生效。</p>
          )}
          <Choices label="阅读方向" value={prefs.rtl ? 'rtl' : 'ltr'}
            options={[['ltr', '左翻 · 国漫', ArrowLeft], ['rtl', '右翻 · 日漫', ArrowRight]]}
            select={dir => change({ rtl: dir === 'rtl' })} />
          {(canSpread || prefs.comicMode === 'auto' || prefs.comicMode === 'spread') && (
            <Choices<ComicSpine> label="双页书脊" value={prefs.comicSpine} select={comicSpine => change({ comicSpine })}
              options={[['book', '拟真书脊'], ['seamless', '无缝拼合'], ['crease', '折痕避让']]} />
          )}
          <Toggle label="合上外屏自动进分镜导读" checked={prefs.outerAutoPanel}
            onChange={outerAutoPanel => change({ outerAutoPanel })} />
          <Toggle label="显示底部胶卷缩略图条" checked={prefs.showFilmstrip}
            onChange={showFilmstrip => change({ showFilmstrip })} />
        </>}

        {comicTab === 'visual' && <>
          <h3>画质增强</h3>
          <Choices<ComicFilter> label="本地画质增强" value={prefs.comicFilter}
            select={comicFilter => change({ comicFilter })}
            options={[['none', '原图'], ['crisp', '线条锐化'], ['bleach', '老漫去黄'], ['ink', '墨水黑白']]} />
          <h3>画布底色</h3>
          <div className="rd-bg-options" role="group" aria-label="画布底色">
            {backgrounds.map(([bg, name]) =>
              <button key={bg} type="button" aria-pressed={prefs.comicBg === bg} onClick={() => change({ comicBg: bg })}>
                <i data-color={bg} />{name}
              </button>)}
          </div>
          <label><ZoomIn size={17} />缩放<input aria-label="漫画缩放" type="range" min="100" max="350" step="5" value={zoom}
            onChange={e => magnify(+e.target.value)} />
            <button type="button" onClick={() => magnify(100)} title="恢复原始大小">{zoom}%</button></label>
          <label><Sun size={17} />画面亮度<input aria-label="画面亮度" type="range" min="35" max="100" step="5" value={prefs.brightness}
            onChange={e => change({ brightness: +e.target.value })} /><output>{prefs.brightness}%</output></label>
          <label><SunDim size={17} />护眼暖光<input aria-label="护眼暖光" type="range" min="0" max="50" step="5" value={prefs.warmth}
            onChange={e => change({ warmth: +e.target.value })} /><output>{prefs.warmth}%</output></label>
          <h3>点击翻页区</h3>
          <Choices<TapZonePreset> label="点击翻页区" value={prefs.tapZone} select={tapZone => change({ tapZone })}
            options={[['standard', '标准左右'], ['onehand-right', '右手单手'], ['onehand-left', '左手单手'], ['vertical', '上下翻页']]} />
          <Toggle label="沉浸模式保留微状态栏" checked={prefs.statusBar}
            onChange={statusBar => change({ statusBar })} />
          <Toggle label="阅读时防止息屏" checked={prefs.keepAwake}
            onChange={keepAwake => change({ keepAwake })} />
        </>}
        {sourceSelector}
        {credits}
      </> : <>
        <Choices<'layout' | 'visual' | 'tools'> label="设置分组" value={tab} select={setTab}
          options={[['layout', '字体排版'], ['visual', '翻页主题'], ['tools', '操控净化']]} />

        {sourceSelector}
        {tab === 'layout' && <>
          <div className="rd-type-preview" aria-label="排版实时预览" style={{
            background: previewTheme.paper,
            color: previewTheme.ink,
            fontFamily: previewFontFamily,
            fontWeight: prefs.fontWeight,
            letterSpacing: prefs.letterSpacing + 'em',
          }}>
            <div className="rd-type-preview-meta">
              <span>{activeFontLabel} · {prefs.size}px · 行距 {prefs.spacing.toFixed(2)}</span>
            </div>
            <div className="rd-type-preview-title" style={{ textAlign: prefs.titleCenter ? 'center' : 'start' }}>
              第一章 远行
            </div>
            <p style={{
              fontSize: Math.round(Math.max(13, Math.min(24, prefs.size * 0.84))) + 'px',
              lineHeight: prefs.spacing,
              textIndent: prefs.textIndent ? '2em' : '0',
              textAlign: prefs.justify ? 'justify' : 'start',
              marginBottom: (prefs.paragraphSpacing * 0.55).toFixed(2) + 'em',
            }}>
              山风穿过长廊，纸页在微光下翻开，字距与行距恰到好处，长读亦觉舒展从容。
            </p>
            <p style={{
              fontSize: Math.round(Math.max(13, Math.min(24, prefs.size * 0.84))) + 'px',
              lineHeight: prefs.spacing,
              textIndent: prefs.textIndent ? '2em' : '0',
              textAlign: prefs.justify ? 'justify' : 'start',
              margin: 0,
            }}>
              夜色渐沉，灯影落在纸面上，恰似翻阅一册装帧精良的实体书。
            </p>
          </div>

          <div className="rd-section-head">
            <h3>排版方案</h3>
            <button type="button" className="rd-reset-btn" onClick={() => change(DEFAULT_NOVEL_TYPOGRAPHY)}>
              <RotateCcw size={13} />恢复默认
            </button>
          </div>
          <div className="rd-preset-row" role="group" aria-label="一键排版方案">
            {NOVEL_TYPOGRAPHY_PRESETS.map(p => (
              <button type="button" key={p.id} aria-pressed={activePreset === p.id} onClick={() => change(p.patch)}>
                {p.label}
              </button>
            ))}
          </div>

          <h3>字号</h3>
          <StepperSlider
            ariaLabel="字号"
            value={prefs.size}
            min={12}
            max={40}
            step={1}
            display={prefs.size + 'px'}
            minusContent={<span className="rd-a-step">A−</span>}
            plusContent={<span className="rd-a-step">A+</span>}
            minusLabel="减小字号"
            plusLabel="增大字号"
            onChange={size => change({ size })}
          />

          <h3>行距</h3>
          <div className="rd-spacing-presets" role="group" aria-label="行距档位">
            {LINE_SPACING_PRESETS.map((item, idx) => (
              <button type="button" key={item.label}
                aria-pressed={Math.abs(prefs.spacing - item.value) < 0.06}
                onClick={() => change({ spacing: item.value })}>
                <LineSpacingGlyph level={idx} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          <StepperSlider
            ariaLabel="行距微调"
            value={prefs.spacing}
            min={1.25}
            max={2.8}
            step={0.05}
            display={prefs.spacing.toFixed(2)}
            minusLabel="减小行距"
            plusLabel="增大行距"
            onChange={spacing => change({ spacing })}
          />

          <h3>正文字体</h3>
          <div className="rd-font-cards" role="group" aria-label="字体">
            {BUILTIN_FONTS.map(f => (
              <button type="button" key={f.id} aria-pressed={prefs.font === f.id}
                style={{ fontFamily: f.family }}
                onClick={() => change({ font: f.id })}>
                <em>字</em><span>{f.label}</span>
              </button>
            ))}
            {customFonts.map(f => (
              <span key={f.id} className="rd-custom-font-card" data-active={prefs.font === f.id || undefined}>
                <button type="button" aria-pressed={prefs.font === f.id}
                  style={{ fontFamily: `"${f.family}", serif` }}
                  onClick={() => change({ font: f.id })}>
                  <em>字</em><span>{f.name}</span>
                </button>
                {onDeleteFont && <button type="button" aria-label={'删除字体 ' + f.name} onClick={() => onDeleteFont(f.id)}>
                  <Trash2 size={13} /></button>}
              </span>
            ))}
            {onUploadFont && <>
              <button type="button" className="rd-upload-font-card" onClick={() => fontInput.current?.click()}>
                <Upload size={15} /><span>导入本地字体</span>
              </button>
              <input ref={fontInput} hidden type="file" accept=".woff2,.woff,.ttf,.otf" onChange={e => {
                const file = e.target.files?.[0];
                if (file) onUploadFont(file);
                e.target.value = '';
              }} />
            </>}
          </div>
          {fontError && <p role="alert" className="rd-err">{fontError}</p>}

          <h3>纸张底色</h3>
          {themeSwatches}

          <h3>字重与边距</h3>
          <Choices<'300' | '400' | '500' | '600'> label="字重" value={weightValue as '300' | '400' | '500' | '600'}
            select={w => change({ fontWeight: Number(w) })}
            options={[['300', '细体'], ['400', '常规'], ['500', '中等'], ['600', '加粗']]} />
          <Choices<MarginPreset> label="页边距" value={prefs.margin} select={margin => change({ margin })}
            options={[['xsmall', '极窄'], ['narrow', '窄'], ['medium', '适中'], ['wide', '宽']]} />

          <h3>版面宽度（大屏留白）</h3>
          <div className="rd-spacing-presets" role="group" aria-label="版面宽度档位">
            {PAGE_WIDTH_PRESETS.map(item => (
              <button type="button" key={item.label}
                aria-pressed={(prefs.pageWidth ?? 0) === item.value}
                onClick={() => change({ pageWidth: item.value })}>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          <StepperSlider
            label="占宽"
            ariaLabel="版面宽度百分比"
            value={prefs.pageWidth && prefs.pageWidth > 0 ? prefs.pageWidth : 66}
            min={50}
            max={100}
            step={2}
            display={prefs.pageWidth && prefs.pageWidth > 0 ? prefs.pageWidth + '%' : '自动'}
            minusLabel="收窄版面"
            plusLabel="加宽版面"
            onChange={pageWidth => change({ pageWidth })}
          />
          {activeNovelMode !== 'scroll' && (
            <Choices<ColumnMode> label="宽屏分栏" value={prefs.columns} select={columns => change({ columns })}
              options={[['auto', '自动'], ['1', '单栏'], ['2', '双栏'], ['3', '三栏']]} />
          )}

          <h3>段距与字距</h3>
          <StepperSlider
            label="段距"
            ariaLabel="段距"
            value={prefs.paragraphSpacing}
            min={0.1}
            max={2.4}
            step={0.1}
            display={prefs.paragraphSpacing.toFixed(1)}
            minusLabel="减小段距"
            plusLabel="增大段距"
            onChange={paragraphSpacing => change({ paragraphSpacing })}
          />
          <StepperSlider
            label="字距"
            ariaLabel="字距"
            value={prefs.letterSpacing}
            min={0}
            max={0.2}
            step={0.01}
            display={prefs.letterSpacing.toFixed(2)}
            minusLabel="减小字距"
            plusLabel="增大字距"
            onChange={letterSpacing => change({ letterSpacing })}
          />

          <div className="rd-inline-toggles">
            <Toggle label="首行缩进" checked={prefs.textIndent} onChange={textIndent => change({ textIndent })} />
            <Toggle label="两端对齐" checked={prefs.justify} onChange={justify => change({ justify })} />
            <Toggle label="标题居中" checked={Boolean(prefs.titleCenter)} onChange={titleCenter => change({ titleCenter })} />
          </div>
        </>}

        {tab === 'visual' && <>
          <h3>翻页模式</h3>
          <Choices<NovelMode> label="翻页模式" value={activeNovelMode} select={novelMode => change({ novelMode })}
            options={novelModeOptions} />
          {activeNovelMode !== 'scroll' && (
            <Choices<ColumnMode> label="分栏" value={prefs.columns} select={columns => change({ columns })}
              options={[['auto', '自动'], ['1', '单栏'], ['2', '双栏'], ['3', '三栏']]} />
          )}
          {!richEbook && activeNovelMode === 'scroll' && (
            <label>滚屏速度<input min="10" max="120" step="5" aria-label="滚屏速度" type="range"
              value={prefs.speed} onChange={e => change({ speed: +e.target.value })} /><output>{prefs.speed}</output></label>
          )}
          <h3>纸张与文字</h3>
          {themeSwatches}
          <Toggle label="跟随系统深浅色" checked={prefs.followSystem} onChange={followSystem => change({ followSystem })} />
          <label><Sun size={17} />阅读亮度<input aria-label="阅读亮度" type="range" min="35" max="100" step="5" value={prefs.brightness}
            onChange={e => change({ brightness: +e.target.value })} /><output>{prefs.brightness}%</output></label>
          <label><SunDim size={17} />护眼暖光<input aria-label="护眼暖光" type="range" min="0" max="50" step="5" value={prefs.warmth}
            onChange={e => change({ warmth: +e.target.value })} /><output>{prefs.warmth}%</output></label>
          <Toggle label="沉浸模式保留微状态栏" checked={prefs.statusBar} onChange={statusBar => change({ statusBar })} />
          <Toggle label="阅读时防止息屏" checked={prefs.keepAwake} onChange={keepAwake => change({ keepAwake })} />
          <p>偏好设置会自动同步到当前账号，跨设备打开保持一致；自定义字体仅保存在本机。</p>
        </>}

        {tab === 'tools' && <>
          <Choices<TapZonePreset> label="点击热区" value={prefs.tapZone} select={tapZone => change({ tapZone })}
            options={[['standard', '标准左右'], ['onehand-right', '右手单手'], ['onehand-left', '左手单手'], ['vertical', '上下翻页']]} />
          <Choices<OpenCCMode> label="繁简转换" value={prefs.opencc} select={opencc => change({ opencc })}
            options={[['none', '保持原文'], ['t2s', '繁 → 简'], ['s2t', '简 → 繁']]} />
          <Toggle label="触屏允许长按选择文本" checked={Boolean(prefs.allowTextSelect)}
            onChange={allowTextSelect => change({ allowTextSelect })} />

          {isTxt && onApplyTxtRule && (
            <div className="rd-section-box">
              <strong>TXT 智能分章规则</strong>
              <div className="rd-font-grid">
                {TXT_SPLIT_PRESETS.map(p => (
                  <button type="button" key={p.id} aria-pressed={prefs.txtRule === p.id}
                    title={p.description}
                    onClick={() => { change({ txtRule: p.id }); onApplyTxtRule(p.id); }}>
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="rd-rule-row">
                <input placeholder="自定义分章正则，如 ^第\\d+话" value={customTxtRegex}
                  onChange={e => setCustomTxtRegex(e.target.value)} />
                <button type="button" className="rd-mini-btn" disabled={!customTxtRegex.trim()} onClick={() => {
                  const rule = 'custom:' + customTxtRegex.trim();
                  change({ txtRule: rule });
                  onApplyTxtRule(rule);
                }}>应用</button>
              </div>
            </div>
          )}

          {!richEbook && (
            <div className="rd-section-box">
              <Toggle label="正文净化与替换" checked={prefs.cleanupEnabled} onChange={cleanupEnabled => change({ cleanupEnabled })} />
              {prefs.cleanupEnabled && <>
                <div className="rd-rule-list">
                  {prefs.cleanupRules.map(r => (
                    <div key={r.id} className="rd-rule-item">
                      <label>
                        <input type="checkbox" checked={r.enabled} onChange={() => toggleRule(r.id)} />
                        <span>{r.name}</span>
                      </label>
                      {!r.builtin && (
                        <button type="button" aria-label="删除规则" onClick={() => deleteRule(r.id)}><Trash2 size={14} /></button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="rd-rule-add">
                  <input placeholder="规则名（可选）" value={ruleName} onChange={e => setRuleName(e.target.value)} />
                  <input placeholder="匹配内容或正则" value={rulePattern} onChange={e => setRulePattern(e.target.value)} />
                  <div className="rd-rule-row">
                    <input placeholder="替换为（留空即删除）" value={ruleReplace} onChange={e => setRuleReplace(e.target.value)} />
                    <label className="rd-chk"><input type="checkbox" checked={ruleRegex} onChange={e => setRuleRegex(e.target.checked)} />正则</label>
                    <button type="button" className="rd-mini-btn" disabled={!rulePattern.trim()} onClick={addCleanupRule}>添加</button>
                  </div>
                </div>
              </>}
            </div>
          )}

          <p>桌面快捷键：←/→ / 空格 / PageUp·Down / J·K 翻页（不切章），Shift+←/→ 切换上下章，分页模式下滚轮可翻页，Ctrl/⌘+F 书内搜索。</p>
        </>}
      </>}
    </section>
  );
}
