import { Minus, Plus, X } from 'lucide-react';

export const fonts = {
  song: '"Songti SC","Noto Serif CJK SC",STSong,SimSun,serif',
  sans: '"PingFang SC","Microsoft YaHei",system-ui,sans-serif',
  kai: 'Kaiti SC,STKaiti,KaiTi,"Noto Serif CJK SC",serif',
};

export type NovelMode = 'scroll' | 'slide' | 'flip';
export type ComicMode = 'scroll' | 'page' | 'spread';

export interface ReaderPrefs {
  font: keyof typeof fonts;
  size: number;
  spacing: number;
  theme: string;
  novelMode: NovelMode;
  comicMode: ComicMode;
  rtl: boolean;
  speed: number;
}

export function loadPrefs(key: string): ReaderPrefs {
  const defaults: ReaderPrefs = {
    theme: 'night', size: 21, spacing: 1.95, font: 'song', novelMode: 'scroll',
    comicMode: 'scroll', rtl: false, speed: 30,
  };
  try {
    return JSON.parse(localStorage.getItem(key + ':prefs') || 'null') || {
      ...defaults, theme: localStorage.getItem(key + ':theme') || defaults.theme,
      size: Number(localStorage.getItem(key + ':size')) || defaults.size,
      spacing: Number(localStorage.getItem(key + ':spacing')) || defaults.spacing,
    };
  } catch { return defaults; }
}

function Choices<T extends string>({ label, value, options, select }: {
  label: string; value: T; options: [T, string][]; select: (choice: T) => void;
}) {
  return <div role="group" aria-label={label} className="rd-choices">
    {options.map(([key, text]) => <button key={key} aria-pressed={key === value} onClick={() => select(key)}>{text}</button>)}
  </div>;
}

export function ReaderSettings({ prefs, change, comic, zoom, magnify, close }: {
  prefs: ReaderPrefs;
  change: (value: Partial<ReaderPrefs>) => void;
  comic: boolean;
  zoom: number;
  magnify: (value: number) => void;
  close: () => void;
}) {
  return <div className="rd-setting-shade" onClick={event => { if (event.currentTarget === event.target) close(); }}>
    <section className="rd-settings" aria-label="阅读设置">
      <div><b>阅读设置</b><button aria-label="关闭设置" onClick={close}><X size={19} /></button></div>
      {comic ? <>
        <Choices<ComicMode> label="漫画模式" value={prefs.comicMode} select={comicMode => change({ comicMode })}
          options={[[ 'scroll', '连续滚动' ], [ 'page', '单页' ], [ 'spread', '横屏双页' ]]} />
        {prefs.comicMode !== 'scroll' && <Choices label="阅读方向" value={prefs.rtl ? 'rtl' : 'ltr'}
          options={[[ 'ltr', '左翻 · 从左到右' ], [ 'rtl', '右翻 · 日漫' ]]} select={dir => change({ rtl: dir === 'rtl' })} />}
        <label>缩放<input aria-label="漫画缩放" type="range" min="100" max="350" step="5" value={zoom} onChange={e => magnify(+e.target.value)} />
          <button onClick={() => magnify(100)} title="恢复原始大小">{zoom}%</button></label>
        <p>双击或双指缩放，放大后可拖动查看。{prefs.comicMode === 'spread' && '竖屏显示单页，横屏并排阅读两页。'}</p>
      </> : <>
        <Choices<NovelMode> label="小说模式" value={prefs.novelMode} select={novelMode => change({ novelMode })}
          options={[[ 'scroll', '上下滚动' ], [ 'slide', '左右滑动' ], [ 'flip', '仿真翻页' ]]} />
        <Choices<keyof typeof fonts> label="字体" value={prefs.font} select={font => change({ font })}
          options={[[ 'song', '宋体' ], [ 'sans', '黑体' ], [ 'kai', '楷体' ]]} />
        <div className="rd-size">字号
          <button aria-label="减小字号" disabled={prefs.size <= 15} onClick={() => change({ size: prefs.size - 1 })}><Minus size={17} /></button>
          <output>{prefs.size}</output>
          <button aria-label="增大字号" disabled={prefs.size >= 36} onClick={() => change({ size: prefs.size + 1 })}><Plus size={17} /></button>
        </div>
        <label>行距<input type="range" min="1.4" max="2.6" step="0.05" value={prefs.spacing} onChange={e => change({ spacing: +e.target.value })} /><output>{prefs.spacing.toFixed(2)}</output></label>
        <Choices label="主题" value={prefs.theme} select={theme => change({ theme })}
          options={[[ 'night', '夜间' ], [ 'paper', '纸张' ], [ 'green', '青绿' ], [ 'black', '纯黑' ]]} />
        {prefs.novelMode === 'scroll' && <label>滚屏速度<input min="10" max="100" step="5" aria-label="滚屏速度" type="range"
          value={prefs.speed} onChange={e => change({ speed: +e.target.value })} /><output>{prefs.speed}</output></label>}
        <p>{prefs.novelMode === 'scroll' ? '点工具栏的播放键自动滚屏，触碰正文暂停。' : '左右滑动或点两侧翻页，点中间隐藏或显示工具栏。'}</p>
      </>}
    </section>
  </div>;
}
