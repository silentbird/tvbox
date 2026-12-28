import { useRef, useState } from 'react';
import { Minus, Plus, Trash2, Upload, X } from 'lucide-react';
import type {
  CleanupRule, ColumnMode, ComicMode, MarginPreset, NovelMode, OpenCCMode, ReaderTheme, TapZonePreset,
} from '../../../server/shared/reading';
import { BUILTIN_FONTS, type CustomFontMeta } from '../../lib/readerFonts';
import { TXT_SPLIT_PRESETS } from '../../lib/readerText';
import { THEME_PALETTE, type ReaderPrefs } from './readerPrefs';

export { fonts } from '../../lib/readerFonts';
export { loadPrefs, type ReaderPrefs } from './readerPrefs';

function Choices<T extends string>({ label, value, options, select }: {
  label: string; value: T; options: [T, string][]; select: (choice: T) => void;
}) {
  return <div role="group" aria-label={label} className="rd-choices">
    {options.map(([key, text]) => (
      <button type="button" key={key} aria-pressed={key === value} onClick={() => select(key)}>{text}</button>
    ))}
  </div>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <div className="rd-toggle-row">
    <span>{label}</span>
    <button type="button" role="switch" aria-checked={checked} className="rd-switch" onClick={() => onChange(!checked)}>
      {checked ? '已开启' : '关闭'}
    </button>
  </div>;
}

export function ReaderSettings({
  prefs, change, comic, richEbook = false, isTxt = false, zoom, magnify, close,
  customFonts = [], fontError = '', onUploadFont, onDeleteFont, onApplyTxtRule,
}: {
  prefs: ReaderPrefs;
  change: (value: Partial<ReaderPrefs>) => void;
  comic: boolean;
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
  const [tab, setTab] = useState<'layout' | 'visual' | 'tools'>('layout');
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

  const novelModeOptions: [NovelMode, string][] = richEbook
    ? [['slide', '翻页'], ['scroll', '滚动'], ['none', '无动画']]
    : [['scroll', '滚动'], ['slide', '滑动'], ['cover', '覆盖'], ['flip', '仿真'], ['none', '无动画']];

  const activeNovelMode: NovelMode = richEbook && (prefs.novelMode === 'cover' || prefs.novelMode === 'flip')
    ? 'slide'
    : prefs.novelMode;

  return <div className="rd-setting-shade" onClick={event => { if (event.currentTarget === event.target) close(); }}>
    <section className="rd-settings" aria-label="阅读设置">
      <div><b>阅读设置</b><button type="button" aria-label="关闭设置" onClick={close}><X size={19} /></button></div>
      {comic ? <>
        <Choices<ComicMode> label="漫画模式" value={prefs.comicMode} select={comicMode => change({ comicMode })}
          options={[['scroll', '连续滚动'], ['page', '单页'], ['spread', '横屏双页']]} />
        {prefs.comicMode !== 'scroll' && <Choices label="阅读方向" value={prefs.rtl ? 'rtl' : 'ltr'}
          options={[['ltr', '左翻 · 从左到右'], ['rtl', '右翻 · 日漫']]} select={dir => change({ rtl: dir === 'rtl' })} />}
        <label>缩放<input aria-label="漫画缩放" type="range" min="100" max="350" step="5" value={zoom} onChange={e => magnify(+e.target.value)} />
          <button type="button" onClick={() => magnify(100)} title="恢复原始大小">{zoom}%</button></label>
        <label>画面亮度<input aria-label="画面亮度" type="range" min="35" max="100" step="5" value={prefs.brightness}
          onChange={e => change({ brightness: +e.target.value })} /><output>{prefs.brightness}%</output></label>
        <label>护眼暖光<input aria-label="护眼暖光" type="range" min="0" max="50" step="5" value={prefs.warmth}
          onChange={e => change({ warmth: +e.target.value })} /><output>{prefs.warmth}%</output></label>
        <Choices<TapZonePreset> label="点击翻页区" value={prefs.tapZone} select={tapZone => change({ tapZone })}
          options={[['standard', '标准左右'], ['onehand-right', '右手单手'], ['onehand-left', '左手单手'], ['vertical', '上下翻页']]} />
        <Toggle label="阅读时防止息屏" checked={prefs.keepAwake} onChange={keepAwake => change({ keepAwake })} />
        <p>桌面快捷键：←/→ / 空格 / PageUp·Down 翻页，Shift+←/→ 切话，分页模式下滚轮可翻页。双击或双指缩放，放大后可拖动查看。{prefs.comicMode === 'spread' && '横屏并排双页，可点顶部「双页对齐」微调封面跨页。'}</p>
      </> : <>
        <Choices<'layout' | 'visual' | 'tools'> label="设置分组" value={tab} select={setTab}
          options={[['layout', '版式字体'], ['visual', '主题护眼'], ['tools', '操控净化']]} />

        {tab === 'layout' && <>
          <Choices<NovelMode> label="翻页模式" value={activeNovelMode} select={novelMode => change({ novelMode })}
            options={novelModeOptions} />
          {activeNovelMode !== 'scroll' && (
            <Choices<ColumnMode> label="分栏" value={prefs.columns} select={columns => change({ columns })}
              options={[['auto', '宽屏双栏'], ['1', '单栏'], ['2', '强制双栏']]} />
          )}
          <div className="rd-font-grid" role="group" aria-label="字体">
            {BUILTIN_FONTS.map(f => (
              <button type="button" key={f.id} aria-pressed={prefs.font === f.id}
                onClick={() => change({ font: f.id })}>{f.label}</button>
            ))}
            {customFonts.map(f => (
              <span key={f.id} className="rd-custom-font">
                <button type="button" aria-pressed={prefs.font === f.id}
                  onClick={() => change({ font: f.id })}>{f.name}</button>
                {onDeleteFont && <button type="button" aria-label={'删除字体 ' + f.name} onClick={() => onDeleteFont(f.id)}>
                  <Trash2 size={13} /></button>}
              </span>
            ))}
            {onUploadFont && <>
              <button type="button" className="rd-upload-font" onClick={() => fontInput.current?.click()}>
                <Upload size={13} />导入字体
              </button>
              <input ref={fontInput} hidden type="file" accept=".woff2,.woff,.ttf,.otf" onChange={e => {
                const file = e.target.files?.[0];
                if (file) onUploadFont(file);
                e.target.value = '';
              }} />
            </>}
          </div>
          {fontError && <p role="alert" className="rd-err">{fontError}</p>}

          <div className="rd-size">字号
            <button type="button" aria-label="减小字号" disabled={prefs.size <= 14} onClick={() => change({ size: prefs.size - 1 })}><Minus size={17} /></button>
            <output>{prefs.size}</output>
            <button type="button" aria-label="增大字号" disabled={prefs.size >= 36} onClick={() => change({ size: prefs.size + 1 })}><Plus size={17} /></button>
          </div>
          <label>行距<input type="range" min="1.3" max="2.6" step="0.05" value={prefs.spacing}
            onChange={e => change({ spacing: +e.target.value })} /><output>{prefs.spacing.toFixed(2)}</output></label>
          <label>段距<input type="range" min="0.2" max="2.0" step="0.1" value={prefs.paragraphSpacing}
            onChange={e => change({ paragraphSpacing: +e.target.value })} /><output>{prefs.paragraphSpacing.toFixed(1)}</output></label>
          <label>字距<input type="range" min="0" max="0.16" step="0.01" value={prefs.letterSpacing}
            onChange={e => change({ letterSpacing: +e.target.value })} /><output>{prefs.letterSpacing.toFixed(2)}</output></label>
          <label>字重<input type="range" min="300" max="700" step="100" value={prefs.fontWeight}
            onChange={e => change({ fontWeight: +e.target.value })} /><output>{prefs.fontWeight}</output></label>
          <Choices<MarginPreset> label="页边距" value={prefs.margin} select={margin => change({ margin })}
            options={[['narrow', '窄边距'], ['medium', '适中'], ['wide', '宽边距']]} />
          <div className="rd-inline-toggles">
            <Toggle label="首行缩进" checked={prefs.textIndent} onChange={textIndent => change({ textIndent })} />
            <Toggle label="两端对齐" checked={prefs.justify} onChange={justify => change({ justify })} />
          </div>
        </>}

        {tab === 'visual' && <>
          <div className="rd-theme-swatches" role="group" aria-label="主题">
            {(Object.keys(THEME_PALETTE) as ReaderTheme[]).map(t => (
              <button type="button" key={t} aria-pressed={!prefs.followSystem && prefs.theme === t}
                style={{ background: THEME_PALETTE[t].paper, color: THEME_PALETTE[t].ink }}
                onClick={() => change({ theme: t, followSystem: false, ...(t === 'eink' ? { novelMode: 'none' } : {}) })}>
                {THEME_PALETTE[t].label}
              </button>
            ))}
          </div>
          <Toggle label="跟随系统深浅色" checked={prefs.followSystem} onChange={followSystem => change({ followSystem })} />
          <label>阅读亮度<input aria-label="阅读亮度" type="range" min="35" max="100" step="5" value={prefs.brightness}
            onChange={e => change({ brightness: +e.target.value })} /><output>{prefs.brightness}%</output></label>
          <label>护眼暖光<input aria-label="护眼暖光" type="range" min="0" max="50" step="5" value={prefs.warmth}
            onChange={e => change({ warmth: +e.target.value })} /><output>{prefs.warmth}%</output></label>
          <Toggle label="沉浸模式保留微状态栏" checked={prefs.statusBar} onChange={statusBar => change({ statusBar })} />
          <Toggle label="阅读时防止息屏" checked={prefs.keepAwake} onChange={keepAwake => change({ keepAwake })} />
          <p>偏好设置会自动同步到当前账号，跨设备打开保持一致；自定义字体仅保存在本机。</p>
        </>}

        {tab === 'tools' && <>
          <Choices<TapZonePreset> label="点击热区" value={prefs.tapZone} select={tapZone => change({ tapZone })}
            options={[['standard', '标准左右'], ['onehand-right', '右手单手'], ['onehand-left', '左手单手'], ['vertical', '上下翻页']]} />
          {!richEbook && activeNovelMode === 'scroll' && (
            <label>滚屏速度<input min="10" max="120" step="5" aria-label="滚屏速度" type="range"
              value={prefs.speed} onChange={e => change({ speed: +e.target.value })} /><output>{prefs.speed}</output></label>
          )}
          <Choices<OpenCCMode> label="繁简转换" value={prefs.opencc} select={opencc => change({ opencc })}
            options={[['none', '保持原文'], ['t2s', '繁 → 简'], ['s2t', '简 → 繁']]} />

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
  </div>;
}
