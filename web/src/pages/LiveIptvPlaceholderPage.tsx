import { useNavigate } from 'react-router-dom';
import { CalendarClock, PictureInPicture2, Radio, Tv } from 'lucide-react';
import { LiveShell } from '../components/live/LiveShell';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function LiveIptvPlaceholderPage() {
  useDocumentTitle('电视 IPTV · 预留入口');
  const navigate = useNavigate();

  return (
    <LiveShell>
      <div className="mx-auto max-w-4xl py-8">
        <div className="rounded-xl border border-white/[0.08] bg-[#12141a] p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#191c24] text-[#4cc38a]">
              <Tv className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <div>
              <h1 className="text-lg font-medium text-zinc-100">电视 IPTV 频道（架构已预留）</h1>
              <p className="mt-0.5 text-xs text-zinc-400">
                当前阶段聚焦虎牙 / 斗鱼 / B 站网络直播，IPTV 频道与 EPG 将复用同一播放与合并内核无缝接入
              </p>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-4">
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-zinc-200">
                <Tv className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                <span>M3U / TXT / TVBox lives</span>
              </div>
              <p className="text-xs leading-5 text-zinc-500">
                支持自动读取订阅配置中的 lives 字段及自定义 M3U 源，提供分组列表、超时自动切源与键盘上下切台。
              </p>
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-4">
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-zinc-200">
                <CalendarClock className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                <span>EPG 电子节目单</span>
              </div>
              <p className="text-xs leading-5 text-zinc-500">
                按天缓存频道节目单，展示当前正在播出进度条与后续预告，无需修改现有三栏导播布局。
              </p>
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-4">
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-zinc-200">
                <PictureInPicture2 className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
                <span>跨源双房合流</span>
              </div>
              <p className="text-xs leading-5 text-zinc-500">
                底层已统一 LiveSource 信号模型，后续可直接把 IPTV 4K 赛事台设为 B 路主画面，搭配虎牙/B 站二路解说。
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-white/[0.08] pt-5">
            <button
              type="button"
              onClick={() => navigate('/live')}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-zinc-100 px-4 text-xs font-medium text-[#0b0c10] transition-colors hover:bg-white"
            >
              <Radio className="h-4 w-4" strokeWidth={1.5} />
              <span>前往网络直播大厅</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/live/studio')}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-[#191c24] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-[#212530]"
            >
              <PictureInPicture2 className="h-4 w-4" strokeWidth={1.5} />
              <span>打开双房合并工作台</span>
            </button>
          </div>
        </div>
      </div>
    </LiveShell>
  );
}
