import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api';

export function SettingsPage() {
  const queryClient = useQueryClient();

  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
  });

  const { data: sysInfo } = useQuery({
    queryKey: ['system', 'info'],
    queryFn: api.systemInfo,
  });

  const { data: tmdbSettings } = useQuery({
    queryKey: ['tmdb', 'settings'],
    queryFn: api.getTmdbSettings,
  });

  const { data: aiSettings } = useQuery({
    queryKey: ['tmdb', 'ai', 'settings'],
    queryFn: api.getAiMatchSettings,
  });

  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // TMDB 表单状态
  const [tmdbEnabled, setTmdbEnabled] = useState(true);
  const [tmdbApiKey, setTmdbApiKey] = useState('');
  const [tmdbProxy, setTmdbProxy] = useState('');
  const [tmdbLang, setTmdbLang] = useState<'zh-CN' | 'zh-TW' | 'en-US'>('zh-CN');
  const [tmdbBusy, setTmdbBusy] = useState(false);
  const [tmdbMsg, setTmdbMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // AI 分集匹配表单状态
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBaseURL, setAiBaseURL] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMsg, setAiMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (config?.apiUrl && !urlInput) {
      setUrlInput(config.apiUrl);
    }
  }, [config?.apiUrl, urlInput]);

  useEffect(() => {
    if (!tmdbSettings) return;
    setTmdbEnabled(tmdbSettings.enabled);
    setTmdbApiKey(tmdbSettings.apiKey);
    setTmdbProxy(tmdbSettings.proxy);
    setTmdbLang(tmdbSettings.language);
  }, [tmdbSettings]);

  useEffect(() => {
    if (!aiSettings) return;
    setAiEnabled(aiSettings.enabled);
    setAiBaseURL(aiSettings.baseURL);
    setAiApiKey(aiSettings.apiKey);
    setAiModel(aiSettings.model);
  }, [aiSettings]);

  const handleLoad = async (e?: FormEvent, overrideUrl?: string) => {
    e?.preventDefault();
    const target = (overrideUrl ?? urlInput).trim();
    if (!target) return;
    setLoading(true);
    setMessage(null);
    try {
      const res = await api.loadConfig(target);
      setUrlInput(target);
      setMessage({
        type: 'ok',
        text: `配置加载成功！共解析出 ${res.sites.length} 个站点${
          res.catNodeRunning ? '（CatNode 配置包已在 Mac mini 后台启动）' : ''
        }`,
      });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      await queryClient.invalidateQueries({ queryKey: ['system', 'info'] });
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '加载配置失败',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveTmdb = async (e: FormEvent) => {
    e.preventDefault();
    setTmdbBusy(true);
    setTmdbMsg(null);
    try {
      await api.updateTmdbSettings({
        enabled: tmdbEnabled,
        apiKey: tmdbApiKey,
        proxy: tmdbProxy,
        language: tmdbLang,
      });
      await queryClient.invalidateQueries({ queryKey: ['tmdb'] });
      setTmdbMsg({ type: 'ok', text: 'TMDB 刮削设置已保存' });
    } catch (err) {
      setTmdbMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setTmdbBusy(false);
    }
  };

  const handleTestTmdb = async () => {
    setTmdbBusy(true);
    setTmdbMsg(null);
    try {
      await api.updateTmdbSettings({
        enabled: tmdbEnabled,
        apiKey: tmdbApiKey,
        proxy: tmdbProxy,
        language: tmdbLang,
      });
      const res = await api.testTmdb();
      setTmdbMsg({ type: 'ok', text: `TMDB 连接正常（图片节点: ${res.imageBase}）` });
      await queryClient.invalidateQueries({ queryKey: ['tmdb', 'settings'] });
    } catch (err) {
      setTmdbMsg({ type: 'err', text: err instanceof Error ? err.message : '连接测试失败' });
    } finally {
      setTmdbBusy(false);
    }
  };

  const handleClearTmdbCache = async () => {
    setTmdbBusy(true);
    setTmdbMsg(null);
    try {
      await api.clearTmdbCache();
      await queryClient.invalidateQueries({ queryKey: ['tmdb'] });
      setTmdbMsg({ type: 'ok', text: '已清空所有 TMDB 刮削缓存' });
    } finally {
      setTmdbBusy(false);
    }
  };

  const handleSaveAi = async (e: FormEvent) => {
    e.preventDefault();
    setAiBusy(true);
    setAiMsg(null);
    try {
      await api.updateAiMatchSettings({
        enabled: aiEnabled,
        baseURL: aiBaseURL,
        apiKey: aiApiKey,
        model: aiModel,
      });
      await queryClient.invalidateQueries({ queryKey: ['tmdb', 'ai', 'settings'] });
      setAiMsg({ type: 'ok', text: 'AI 分集匹配设置已保存' });
    } catch (err) {
      setAiMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 pb-16 pt-6 sm:px-6">
      <h1 className="text-xl font-semibold text-white">设置与视频源管理</h1>

      {/* 配置源导入 */}
      <section className="rounded-2xl border border-white/8 bg-white/[0.03] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-medium text-white">TVBox / CatNode 配置源</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              支持 CatNode 配置包（index.js / index.js.md5）、配置中心地址以及标准 JSON 采集源。
            </p>
          </div>
          {config?.catNodeRunning && (
            <a
              href="/website"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400/15 px-3.5 py-2 text-xs font-medium text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-400/25"
            >
              打开 CatNode 配置中心（配网盘 Cookie）
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        <form onSubmit={handleLoad} className="flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            value={urlInput}
            onChange={e => setUrlInput(e.target.value)}
            placeholder="https://example.com/index.js.md5 或 TVBox JSON 地址"
            className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || !urlInput.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {loading ? '加载中...' : '加载配置'}
          </button>
        </form>

        {message && (
          <div
            className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs ${
              message.type === 'ok'
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
            }`}
          >
            {message.text}
          </div>
        )}

        {/* 配置历史 */}
        {(config?.apiHistory.length ?? 0) > 0 && (
          <div className="mt-5">
            <h3 className="mb-2 text-xs font-medium text-zinc-500">历史配置地址</h3>
            <div className="space-y-1.5">
              {config!.apiHistory.map(histUrl => (
                <div
                  key={histUrl}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/6 bg-black/20 px-3 py-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => void handleLoad(undefined, histUrl)}
                    className="min-w-0 flex-1 truncate text-left text-zinc-300 hover:text-amber-300"
                    title={histUrl}
                  >
                    {histUrl}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.removeApiHistory(histUrl);
                      await queryClient.invalidateQueries({ queryKey: ['config'] });
                    }}
                    className="shrink-0 text-zinc-500 hover:text-rose-300"
                    title="移除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* TMDB 刮削设置 */}
      <section className="rounded-2xl border border-white/8 bg-white/[0.03] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-base font-medium text-white">TMDB 影视刮削</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                自动补全高清背景图、官方 Logo、评分分级、演员头像以及每集剧照与简介。
              </p>
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={tmdbEnabled}
              onChange={e => setTmdbEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            启用 TMDB 刮削
          </label>
        </div>

        <form onSubmit={handleSaveTmdb} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">
                API Key / Read Access Token（留空使用内置 Key）
              </span>
              <input
                type="text"
                value={tmdbApiKey}
                onChange={e => setTmdbApiKey(e.target.value)}
                placeholder="可选：填写自己的 TMDB v3 Key 或 v4 JWT"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">反代地址（可选，默认 api.tmdb.org）</span>
              <input
                type="text"
                value={tmdbProxy}
                onChange={e => setTmdbProxy(e.target.value)}
                placeholder="https://your-tmdb-proxy.example.com"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2">
              <span className="text-xs text-zinc-400">资料语言</span>
              <select
                value={tmdbLang}
                onChange={e => setTmdbLang(e.target.value as 'zh-CN' | 'zh-TW' | 'en-US')}
                className="rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-400/60 focus:outline-none"
              >
                <option value="zh-CN">简体中文</option>
                <option value="zh-TW">繁體中文</option>
                <option value="en-US">English</option>
              </select>
              <span className="ml-2 text-xs text-zinc-500">
                已缓存 {tmdbSettings?.cachedCount ?? 0} 部作品
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={tmdbBusy}
                onClick={() => void handleClearTmdbCache()}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                清空缓存
              </button>
              <button
                type="button"
                disabled={tmdbBusy}
                onClick={() => void handleTestTmdb()}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs text-zinc-200 hover:bg-white/12 disabled:opacity-50"
              >
                测试连接
              </button>
              <button
                type="submit"
                disabled={tmdbBusy}
                className="rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                保存设置
              </button>
            </div>
          </div>

          {tmdbMsg && (
            <div
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                tmdbMsg.type === 'ok'
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              {tmdbMsg.text}
            </div>
          )}
        </form>
      </section>

      {/* AI 辅助分集匹配设置（对应 iOS AIMatchSettings） */}
      <section className="rounded-2xl border border-white/8 bg-white/[0.03] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-medium text-white">AI 辅助分集匹配（可选）</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              当网盘文件名过于混乱（如仅含日期、上下集、加更花絮）规则对不上时，调用 OpenAI 兼容模型自动对应 TMDB 分集并缓存。
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={aiEnabled}
              onChange={e => setAiEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            启用 AI 匹配
          </label>
        </div>

        <form onSubmit={handleSaveAi} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">接口地址（到 /v1）</span>
              <input
                type="text"
                value={aiBaseURL}
                onChange={e => setAiBaseURL(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">API Key</span>
              <input
                type="password"
                value={aiApiKey}
                onChange={e => setAiApiKey(e.target.value)}
                placeholder="sk-..."
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">模型名</span>
              <input
                type="text"
                value={aiModel}
                onChange={e => setAiModel(e.target.value)}
                placeholder="deepseek-chat / gpt-4o-mini"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={aiBusy}
              className="rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
            >
              保存 AI 设置
            </button>
          </div>
          {aiMsg && (
            <div
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                aiMsg.type === 'ok'
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              {aiMsg.text}
            </div>
          )}
        </form>
      </section>

      {/* Mac mini 服务器状态 */}
      <section className="rounded-2xl border border-white/8 bg-white/[0.03] p-5">
        <div className="mb-4 flex items-center gap-2">
          <Server className="h-4 w-4 text-amber-400" />
          <h2 className="text-base font-medium text-white">服务端运行状态</h2>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-white/6 bg-black/25 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Cpu className="h-3.5 w-3.5 text-amber-400" />
              运行环境 & 硬件加速
            </div>
            <p className="mt-2 text-sm font-medium text-white">
              Node {sysInfo?.nodeVersion || '-'} ({sysInfo?.platform}/{sysInfo?.arch})
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              FFmpeg：{sysInfo?.ffmpeg ? '已就绪' : '未安装'} · VideoToolbox 硬转：
              <span className={sysInfo?.videoToolbox ? 'text-emerald-300' : 'text-zinc-500'}>
                {sysInfo?.videoToolbox ? '可用' : '不可用'}
              </span>
            </p>
          </div>

          <div className="rounded-xl border border-white/6 bg-black/25 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              CatNode 与站点状态
            </div>
            <p className="mt-2 text-sm font-medium text-white">
              已加载 {config?.sites.length ?? 0} 个站点
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              CatNode 运行时：
              {sysInfo?.catNodeRunning ? `运行中 (127.0.0.1:${sysInfo.catNodePort})` : '未启动'}
            </p>
          </div>

          <div className="rounded-xl border border-white/6 bg-black/25 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Globe className="h-3.5 w-3.5 text-sky-400" />
              局域网访问地址（手机/平板浏览器打开）
            </div>
            <div className="mt-2 space-y-1 text-xs text-zinc-200">
              {(sysInfo?.lanUrls.length ?? 0) > 0 ? (
                sysInfo!.lanUrls.map(u => (
                  <p key={u} className="font-mono text-amber-200">
                    {u}
                  </p>
                ))
              ) : (
                <p className="text-zinc-500">请使用本机 IP 访问</p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-white/6 bg-black/25 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Lock className="h-3.5 w-3.5 text-amber-400" />
              访问安全
            </div>
            <p className="mt-2 text-sm font-medium text-white">
              密码保护：{sysInfo?.passwordEnabled ? '已开启' : '未开启（仅建议局域网使用）'}
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              对外网开放前请设置环境变量 <code className="text-zinc-200">TVBOX_PASSWORD</code>
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
