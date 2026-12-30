import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  Loader2,
  Lock,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api';
import { copyTextToClipboard } from '../lib/mobile';
import { useDocumentTitle, useSiteName } from '../lib/useDocumentTitle';
import { BrandLogo } from '../components/BrandLogo';
import { ClientCacheSection } from '../components/ClientCacheSection';
import { DirectPlayExtensionSection } from '../components/DirectPlayExtensionSection';
import { JarBridgeSection } from '../components/JarBridgeSection';
import { LiveSettingsSection } from '../components/live/LiveSettingsSection';
import { SiteManagerSection } from '../components/SiteManagerSection';
import type { DanmakuSourceConfig } from '../lib/types';

export function SettingsPage() {
  useDocumentTitle('设置');
  const currentSiteName = useSiteName();
  const queryClient = useQueryClient();

  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
    staleTime: 30_000,
  });

  const { data: sysInfo } = useQuery({
    queryKey: ['system', 'info'],
    queryFn: api.systemInfo,
    staleTime: 60_000,
  });

  const { data: tmdbSettings } = useQuery({
    queryKey: ['tmdb', 'settings'],
    queryFn: api.getTmdbSettings,
    staleTime: 60_000,
  });

  const { data: ratingsSettings } = useQuery({
    queryKey: ['ratings', 'settings'],
    queryFn: api.getRatingsSettings,
    staleTime: 60_000,
  });

  const { data: aiSettings } = useQuery({
    queryKey: ['tmdb', 'ai', 'settings'],
    queryFn: api.getAiMatchSettings,
    staleTime: 60_000,
  });

  const { data: panSouSettings } = useQuery({
    queryKey: ['settings', 'pansou'],
    queryFn: api.getPanSouSettings,
    staleTime: 60_000,
  });

  const { data: danmakuSettings } = useQuery({
    queryKey: ['danmaku', 'settings'],
    queryFn: api.getDanmakuSettings,
    staleTime: 60_000,
  });

  const { data: watchStatusSettings } = useQuery({
    queryKey: ['watchlist', 'settings'],
    queryFn: api.getWatchStatusSettings,
    staleTime: 60_000,
  });
  const [watchSettingsBusy, setWatchSettingsBusy] = useState(false);
  const [watchSettingsMsg, setWatchSettingsMsg] = useState<string | null>(null);

  const handleToggleWatchStatusSetting = async (
    key: 'autoMarkWatching' | 'autoMarkWatched',
    nextVal: boolean,
  ) => {
    setWatchSettingsBusy(true);
    setWatchSettingsMsg(null);
    try {
      await api.updateWatchStatusSettings({ [key]: nextVal });
      await queryClient.invalidateQueries({ queryKey: ['watchlist', 'settings'] });
      setWatchSettingsMsg('观影状态联动设置已保存');
    } finally {
      setWatchSettingsBusy(false);
    }
  };

  // 站点名称表单状态
  const [siteNameInput, setSiteNameInput] = useState('');
  const [siteNameBusy, setSiteNameBusy] = useState(false);
  const [siteNameMsg, setSiteNameMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [urlInput, setUrlInput] = useState('');
  const [batchUrlsInput, setBatchUrlsInput] = useState('');
  const [showBatchImport, setShowBatchImport] = useState(false);
  const [loading, setLoading] = useState(false);
  const [subBusyId, setSubBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  // 订阅源列表 & 历史配置地址折叠/搜索/筛选状态（防止几十条源撑满整个设置页）
  const [subsExpanded, setSubsExpanded] = useState(false);
  const [subsSearch, setSubsSearch] = useState('');
  const [subsFilter, setSubsFilter] = useState<'all' | 'enabled' | 'disabled' | 'error'>('all');
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyHideSubscribed, setHistoryHideSubscribed] = useState(true);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const subSummary = useMemo(() => {
    const all = config?.subscriptions ?? [];
    let enabledCount = 0;
    let disabledCount = 0;
    let errorCount = 0;
    const urlSet = new Set<string>();
    for (const s of all) {
      if (s.enabled) enabledCount += 1;
      else disabledCount += 1;
      if (s.lastError) errorCount += 1;
      urlSet.add(s.url.trim().toLowerCase());
    }
    const q = subsSearch.trim().toLowerCase();
    const filtered = all.filter(s => {
      if (subsFilter === 'enabled' && !s.enabled) return false;
      if (subsFilter === 'disabled' && s.enabled) return false;
      if (subsFilter === 'error' && !s.lastError) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.url.toLowerCase().includes(q)) return false;
      return true;
    });
    // 折叠态仅展示前 4 条（优先展示有异常的订阅以便第一时间发现故障）
    const preview = [...all]
      .sort((a, b) => (b.lastError ? 1 : 0) - (a.lastError ? 1 : 0))
      .slice(0, 4);
    return { all, enabledCount, disabledCount, errorCount, urlSet, filtered, preview };
  }, [config?.subscriptions, subsSearch, subsFilter]);

  const historySummary = useMemo(() => {
    const all = config?.apiHistory ?? [];
    const unadded = all.filter(u => !subSummary.urlSet.has(u.trim().toLowerCase()));
    const q = historySearch.trim().toLowerCase();
    const base = historyHideSubscribed && unadded.length > 0 ? unadded : all;
    const filtered = q ? base.filter(u => u.toLowerCase().includes(q)) : base;
    return { all, unaddedCount: unadded.length, filtered };
  }, [config?.apiHistory, subSummary.urlSet, historySearch, historyHideSubscribed]);

  // TMDB 表单状态
  const [tmdbEnabled, setTmdbEnabled] = useState(true);
  const [tmdbApiKey, setTmdbApiKey] = useState('');
  const [tmdbProxy, setTmdbProxy] = useState('');
  const [tmdbLang, setTmdbLang] = useState<'zh-CN' | 'zh-TW' | 'en-US'>('zh-CN');
  const [tmdbBusy, setTmdbBusy] = useState(false);
  const [tmdbMsg, setTmdbMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 多平台评分表单状态
  const [ratingsEnabled, setRatingsEnabled] = useState(true);
  const [omdbApiKey, setOmdbApiKey] = useState('');
  const [mdblistApiKey, setMdblistApiKey] = useState('');
  const [ratingsBusy, setRatingsBusy] = useState(false);
  const [ratingsMsg, setRatingsMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // AI 分集匹配表单状态
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBaseURL, setAiBaseURL] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMsg, setAiMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // PanSou 独立网盘聚合搜索表单状态
  const [panSouEnabled, setPanSouEnabled] = useState(false);
  const [panSouBaseUrl, setPanSouBaseUrl] = useState('');
  const [panSouToken, setPanSouToken] = useState('');
  const [panSouUsername, setPanSouUsername] = useState('');
  const [panSouPassword, setPanSouPassword] = useState('');
  const [panSouClouds, setPanSouClouds] = useState<string[]>(['quark', 'baidu']);
  const [panSouBusy, setPanSouBusy] = useState(false);
  const [panSouMsg, setPanSouMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 弹幕默认设置表单状态
  const [dmEnabled, setDmEnabled] = useState(true);
  const [dmActiveSourceId, setDmActiveSourceId] = useState('auto');
  const [dmCustomSources, setDmCustomSources] = useState<DanmakuSourceConfig[]>([]);
  const [dmNewName, setDmNewName] = useState('');
  const [dmNewUrl, setDmNewUrl] = useState('');
  const [dmOpacity, setDmOpacity] = useState(0.85);
  const [dmFontSize, setDmFontSize] = useState(22);
  const [dmArea, setDmArea] = useState(50);
  const [dmBusy, setDmBusy] = useState(false);
  const [dmTestingId, setDmTestingId] = useState<string | null>(null);
  const [dmMsg, setDmMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 数据备份导入导出状态
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSiteNameInput(currentSiteName);
  }, [currentSiteName]);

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
    if (!ratingsSettings) return;
    setRatingsEnabled(ratingsSettings.enabled);
    setOmdbApiKey(ratingsSettings.omdbApiKey);
    setMdblistApiKey(ratingsSettings.mdblistApiKey);
  }, [ratingsSettings]);

  useEffect(() => {
    if (!aiSettings) return;
    setAiEnabled(aiSettings.enabled);
    setAiBaseURL(aiSettings.baseURL);
    setAiApiKey(aiSettings.apiKey);
    setAiModel(aiSettings.model);
  }, [aiSettings]);

  useEffect(() => {
    if (!panSouSettings) return;
    setPanSouEnabled(panSouSettings.enabled);
    setPanSouBaseUrl(panSouSettings.baseUrl);
    setPanSouToken(panSouSettings.token);
    setPanSouUsername(panSouSettings.username);
    setPanSouPassword(panSouSettings.password);
    setPanSouClouds(panSouSettings.cloudTypes?.length ? panSouSettings.cloudTypes : ['quark', 'baidu']);
  }, [panSouSettings]);

  useEffect(() => {
    if (!danmakuSettings) return;
    setDmEnabled(danmakuSettings.enabled);
    setDmActiveSourceId(danmakuSettings.activeSourceId || 'auto');
    setDmCustomSources(danmakuSettings.customSources ?? []);
    setDmOpacity(danmakuSettings.opacity);
    setDmFontSize(danmakuSettings.fontSize);
    setDmArea(danmakuSettings.area);
  }, [danmakuSettings]);

  const handleSaveSiteName = async (e: FormEvent) => {
    e.preventDefault();
    setSiteNameBusy(true);
    setSiteNameMsg(null);
    try {
      const res = await api.updateSiteBranding(siteNameInput);
      setSiteNameInput(res.siteName);
      await queryClient.invalidateQueries({ queryKey: ['auth', 'status'] });
      setSiteNameMsg({ type: 'ok', text: `站点名称已更新为「${res.siteName}」` });
    } catch (err) {
      setSiteNameMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSiteNameBusy(false);
    }
  };

  const handleLoad = async (e?: FormEvent, overrideUrl?: string, mode: 'replace' | 'merge' = 'merge') => {
    e?.preventDefault();
    const target = (overrideUrl ?? urlInput).trim();
    if (!target) return;
    setLoading(true);
    setMessage(null);
    try {
      const res = await api.loadConfig(target, mode);
      setUrlInput(target);
      const execCount = res.sites.filter(s => s.executable !== false && s.websiteBundleType !== 4).length;
      setMessage({
        type: 'ok',
        text: `${mode === 'merge' ? '已并入多源池' : '已切换为单源'}，当前共 ${res.sites.length} 个站点（Web 可执行 ${execCount} 个${
          res.dedupRemovedCount ? `，已去重 ${res.dedupRemovedCount} 个` : ''
        }）${res.catNodeRunning ? ' · CatNode 已运行' : ''}`,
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

  const handleBatchImport = async (e: FormEvent) => {
    e.preventDefault();
    if (!batchUrlsInput.trim()) return;
    setLoading(true);
    setMessage(null);
    try {
      const res = await api.addSubscriptions({ urlsText: batchUrlsInput });
      const okItems = res.results.filter(r => r.ok);
      const failItems = res.results.filter(r => !r.ok);
      const execTotal = res.config.sites.filter(
        s => s.executable !== false && s.websiteBundleType !== 4,
      ).length;
      const summaryParts = [
        `成功导入 ${okItems.length}/${res.results.length} 条订阅`,
        `统一池共 ${res.config.sites.length} 站（Web 可执行 ${execTotal} 站）`,
      ];
      if (res.config.dedupRemovedCount) {
        summaryParts.push(`已自动去重 ${res.config.dedupRemovedCount} 站`);
      }
      if (failItems.length > 0) {
        summaryParts.push(`失败 ${failItems.length} 条（已在订阅列表标出原因）`);
      }
      setMessage({
        type: okItems.length > 0 ? 'ok' : 'err',
        text: summaryParts.join(' · '),
      });
      if (okItems.length > 0) {
        setBatchUrlsInput('');
        setShowBatchImport(false);
      }
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      await queryClient.invalidateQueries({ queryKey: ['system', 'info'] });
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '批量导入失败',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleToggleSubscription = async (id: string, enabled: boolean) => {
    setSubBusyId(id);
    setMessage(null);
    try {
      await api.toggleSubscription(id, enabled);
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      await queryClient.invalidateQueries({ queryKey: ['system', 'info'] });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : '切换失败' });
    } finally {
      setSubBusyId(null);
    }
  };

  const handleSyncSubscription = async (id: string) => {
    setSubBusyId(id);
    setMessage(null);
    try {
      const res = await api.syncSubscription(id);
      const execCount = res.sites.filter(s => s.executable !== false && s.websiteBundleType !== 4).length;
      setMessage({
        type: 'ok',
        text: `刷新成功，统一池共 ${res.sites.length} 站（Web 可执行 ${execCount} 站）`,
      });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      await queryClient.invalidateQueries({ queryKey: ['system', 'info'] });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : '刷新失败' });
    } finally {
      setSubBusyId(null);
    }
  };

  const handleSyncAllSubscriptions = async () => {
    setLoading(true);
    setMessage(null);
    try {
      const res = await api.syncAllSubscriptions();
      const okCount = res.results.filter(r => r.ok).length;
      const execCount = res.config.sites.filter(
        s => s.executable !== false && s.websiteBundleType !== 4,
      ).length;
      setMessage({
        type: okCount > 0 ? 'ok' : 'err',
        text: `已同步 ${okCount}/${res.results.length} 条启用订阅 · 当前 Web 可执行 ${execCount} 站${
          res.config.dedupRemovedCount ? ` · 已去重 ${res.config.dedupRemovedCount} 站` : ''
        }`,
      });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      await queryClient.invalidateQueries({ queryKey: ['system', 'info'] });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : '全部刷新失败' });
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveSubscription = async (id: string) => {
    setSubBusyId(id);
    setMessage(null);
    try {
      await api.removeSubscription(id);
      await queryClient.invalidateQueries({ queryKey: ['config'] });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : '移除失败' });
    } finally {
      setSubBusyId(null);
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

  const handleSaveRatings = async (e: FormEvent) => {
    e.preventDefault();
    setRatingsBusy(true);
    setRatingsMsg(null);
    try {
      await api.updateRatingsSettings({
        enabled: ratingsEnabled,
        omdbApiKey,
        mdblistApiKey,
      });
      await queryClient.invalidateQueries({ queryKey: ['ratings'] });
      await queryClient.invalidateQueries({ queryKey: ['external-ratings'] });
      setRatingsMsg({ type: 'ok', text: '多平台评分设置已保存' });
    } catch (err) {
      setRatingsMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setRatingsBusy(false);
    }
  };

  const handleClearRatingsCache = async () => {
    setRatingsBusy(true);
    setRatingsMsg(null);
    try {
      await api.clearRatingsCache();
      await queryClient.invalidateQueries({ queryKey: ['ratings'] });
      await queryClient.invalidateQueries({ queryKey: ['external-ratings'] });
      setRatingsMsg({ type: 'ok', text: '已清空多平台评分缓存' });
    } catch (err) {
      setRatingsMsg({ type: 'err', text: err instanceof Error ? err.message : '清空失败' });
    } finally {
      setRatingsBusy(false);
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

  const handleTestAi = async () => {
    setAiBusy(true);
    setAiMsg(null);
    try {
      await api.updateAiMatchSettings({
        enabled: aiEnabled,
        baseURL: aiBaseURL,
        apiKey: aiApiKey,
        model: aiModel,
      });
      const res = await api.testAiMatch();
      await queryClient.invalidateQueries({ queryKey: ['tmdb', 'ai', 'settings'] });
      setAiMsg({ type: 'ok', text: `AI 连接正常（模型: ${res.model} · 耗时 ${res.latencyMs}ms）` });
    } catch (err) {
      setAiMsg({ type: 'err', text: err instanceof Error ? err.message : '连接测试失败' });
    } finally {
      setAiBusy(false);
    }
  };

  const handleClearAiCache = async () => {
    setAiBusy(true);
    setAiMsg(null);
    try {
      await api.clearAiCache();
      await queryClient.invalidateQueries({ queryKey: ['tmdb', 'ai', 'settings'] });
      setAiMsg({ type: 'ok', text: '已清空 AI 分集匹配缓存' });
    } catch (err) {
      setAiMsg({ type: 'err', text: err instanceof Error ? err.message : '清空失败' });
    } finally {
      setAiBusy(false);
    }
  };

  const handleTogglePanSouCloud = (cloud: string) => {
    setPanSouClouds(prev => {
      if (prev.includes(cloud)) {
        const next = prev.filter(c => c !== cloud);
        return next.length > 0 ? next : prev;
      }
      return [...prev, cloud];
    });
  };

  const handleSavePanSou = async (e: FormEvent) => {
    e.preventDefault();
    setPanSouBusy(true);
    setPanSouMsg(null);
    try {
      await api.updatePanSouSettings({
        enabled: panSouEnabled,
        baseUrl: panSouBaseUrl,
        token: panSouToken,
        username: panSouUsername,
        password: panSouPassword,
        cloudTypes: panSouClouds,
      });
      await queryClient.invalidateQueries({ queryKey: ['settings', 'pansou'] });
      await queryClient.invalidateQueries({ queryKey: ['tmdb', 'expand-info'] });
      setPanSouMsg({ type: 'ok', text: 'PanSou 网盘聚合搜索设置已保存' });
    } catch (err) {
      setPanSouMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setPanSouBusy(false);
    }
  };

  const handleTestPanSou = async () => {
    setPanSouBusy(true);
    setPanSouMsg(null);
    try {
      const res = await api.testPanSou({
        baseUrl: panSouBaseUrl,
        token: panSouToken,
        username: panSouUsername,
        password: panSouPassword,
      });
      setPanSouMsg({ type: res.ok ? 'ok' : 'err', text: res.message });
    } catch (err) {
      setPanSouMsg({ type: 'err', text: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setPanSouBusy(false);
    }
  };

  const handleSaveDanmaku = async (e: FormEvent) => {
    e.preventDefault();
    setDmBusy(true);
    setDmMsg(null);
    try {
      await api.updateDanmakuSettings({
        enabled: dmEnabled,
        activeSourceId: dmActiveSourceId,
        customSources: dmCustomSources,
        opacity: dmOpacity,
        fontSize: dmFontSize,
        area: dmArea,
      });
      await queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] });
      setDmMsg({ type: 'ok', text: '弹幕设置已保存' });
    } catch (err) {
      setDmMsg({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setDmBusy(false);
    }
  };

  const handleAddDanmakuSource = () => {
    const cleanedUrl = dmNewUrl.trim().replace(/\/+$/, '');
    if (!cleanedUrl || !/^https?:\/\//i.test(cleanedUrl)) {
      setDmMsg({ type: 'err', text: '请输入以 http:// 或 https:// 开头的弹幕 API 基地址' });
      return;
    }
    if (dmCustomSources.some(s => s.apiBase.toLowerCase() === cleanedUrl.toLowerCase())) {
      setDmMsg({ type: 'err', text: '该弹幕库地址已在列表中' });
      return;
    }
    const id = `custom-${Date.now().toString(36)}`;
    const name = dmNewName.trim() || `备选弹幕库 ${dmCustomSources.length + 1}`;
    setDmCustomSources(prev => [...prev, { id, name, apiBase: cleanedUrl, enabled: true }]);
    setDmNewName('');
    setDmNewUrl('');
    setDmMsg({ type: 'ok', text: `已添加「${name}」，点击下方“保存弹幕设置”生效` });
  };

  const handleRemoveDanmakuSource = (id: string) => {
    setDmCustomSources(prev => prev.filter(s => s.id !== id));
    if (dmActiveSourceId === id) {
      setDmActiveSourceId('auto');
    }
  };

  const handleToggleDanmakuSource = (id: string) => {
    setDmCustomSources(prev => prev.map(s => (s.id === id ? { ...s, enabled: !s.enabled } : s)));
  };

  const handleTestDanmakuSource = async (opts: { key: string; sourceId?: string; apiBase?: string }) => {
    setDmTestingId(opts.key);
    setDmMsg(null);
    try {
      const res = await api.testDanmakuSource({ sourceId: opts.sourceId, apiBase: opts.apiBase });
      setDmMsg({ type: 'ok', text: res.message });
    } catch (err) {
      setDmMsg({ type: 'err', text: err instanceof Error ? err.message : '弹幕库测试失败' });
    } finally {
      setDmTestingId(null);
    }
  };

  const handleClearDanmakuBindings = async () => {
    setDmBusy(true);
    setDmMsg(null);
    try {
      await api.clearDanmakuBindings();
      await queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] });
      setDmMsg({ type: 'ok', text: '已清空所有作品弹幕匹配记忆' });
    } catch (err) {
      setDmMsg({ type: 'err', text: err instanceof Error ? err.message : '清空失败' });
    } finally {
      setDmBusy(false);
    }
  };

  const [confirmRemoveSubId, setConfirmRemoveSubId] = useState<string | null>(null);
  const [pendingReplaceFile, setPendingReplaceFile] = useState<File | null>(null);
  const [copiedLanUrl, setCopiedLanUrl] = useState<string | null>(null);

  const executeImportFile = async (file: File, mode: 'merge' | 'replace') => {
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await api.importBackup(parsed, mode);
      await queryClient.invalidateQueries();
      setBackupMsg({
        type: 'ok',
        text: `${res.mode === 'merge' ? '合并' : '覆盖'}导入成功：当前共 ${res.watchHistoryCount} 条历史、${res.favoritesCount} 条收藏、${res.apiHistoryCount} 条配置源历史、${res.tmdbOverridesCount} 条 TMDB 手动覆盖`,
      });
    } catch (err) {
      setBackupMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '导入失败，请确认文件为有效的备份 JSON',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (importMode === 'replace') {
      setPendingReplaceFile(file);
      return;
    }
    await executeImportFile(file, 'merge');
  };

  const SETTINGS_JUMP_TABS = [
    { id: 'sec-sources', label: '视频源' },
    { id: 'sec-sites', label: '站点管理' },
    { id: 'sec-tmdb', label: 'TMDB' },
    { id: 'sec-danmaku', label: '弹幕' },
    { id: 'sec-backup', label: '备份' },
    { id: 'sec-cache', label: '缓存与离线' },
    { id: 'sec-status', label: '服务状态' },
  ];

  return (
    <div className="pv-settings mx-auto max-w-4xl space-y-5 px-4 pb-10 pt-3 sm:space-y-6 sm:px-6 sm:pb-16 sm:pt-6">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold text-white sm:text-xl">设置与视频源管理</h1>
          {sysInfo?.passwordEnabled && (
            <Link to="/account" className="inline-flex min-h-10 items-center gap-1.5 text-sm text-amber-300 hover:text-amber-200">
              <Lock size={15} />账号管理<ChevronRight size={15} />
            </Link>
          )}
        </div>
        {/* 手机端吸顶分组快跳条，避免在长设置页里反复长距离翻找 */}
        <nav
          aria-label="设置分组跳转"
          className="safe-sticky-live scroll-fade-r no-scrollbar sticky z-20 -mx-4 flex items-center gap-1.5 overflow-x-auto border-b border-white/6 bg-[#0b0c10]/94 px-4 py-2 backdrop-blur-md sm:hidden"
        >
          {SETTINGS_JUMP_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                document.getElementById(tab.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className="h-8 shrink-0 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 transition-colors active:bg-amber-400/20"
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* 站点名称与外观 */}
      <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-3.5 flex items-center gap-3">
          <BrandLogo className="h-9 w-9 shrink-0" />
          <div>
            <h2 className="text-base font-medium text-white">站点名称</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              自定义导航栏、登录页与浏览器标签页显示的影院名称（留空恢复默认 CineBox）
            </p>
          </div>
        </div>
        <form onSubmit={handleSaveSiteName} className="flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            maxLength={32}
            value={siteNameInput}
            onChange={e => setSiteNameInput(e.target.value)}
            placeholder="CineBox"
            className="h-10 flex-1 rounded-lg border border-white/10 bg-black/30 px-3.5 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
          />
          <button
            type="submit"
            disabled={siteNameBusy}
            className="h-10 rounded-lg bg-amber-400 px-5 text-xs font-medium text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
          >
            {siteNameBusy ? '保存中…' : '保存名称'}
          </button>
        </form>
        {siteNameMsg && (
          <div
            className={`mt-3 rounded-xl border px-3.5 py-2 text-xs ${
              siteNameMsg.type === 'ok'
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
            }`}
          >
            {siteNameMsg.text}
          </div>
        )}
      </section>

      {/* 观影状态联动设置 */}
      <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-3.5 flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/25">
            <BookmarkCheck className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-base font-medium text-white">观影状态自动流转</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              播放影片时自动联动更新「想看 / 正在追 / 已看」片单状态
            </p>
          </div>
        </div>
        <div className="space-y-3">
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-white/6 bg-black/20 px-4 py-3">
            <div>
              <div className="text-sm font-medium text-zinc-100">起播「想看」自动转为「正在追」</div>
              <p className="mt-0.5 text-xs text-zinc-400">
                开始播放片单中标记为「想看」的影片后，自动将其移入「正在追」。
              </p>
            </div>
            <input
              type="checkbox"
              disabled={watchSettingsBusy}
              checked={watchStatusSettings?.autoMarkWatching ?? true}
              onChange={e =>
                void handleToggleWatchStatusSetting('autoMarkWatching', e.target.checked)
              }
              className="h-4 w-4 accent-amber-400"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-white/6 bg-black/20 px-4 py-3">
            <div>
              <div className="text-sm font-medium text-zinc-100">播完自动标记为「已看」</div>
              <p className="mt-0.5 text-xs text-zinc-400">
                电影自然播完或剧集最后一集播完（进度 ≥95%）时，自动标记为「已看」。
              </p>
            </div>
            <input
              type="checkbox"
              disabled={watchSettingsBusy}
              checked={watchStatusSettings?.autoMarkWatched ?? true}
              onChange={e =>
                void handleToggleWatchStatusSetting('autoMarkWatched', e.target.checked)
              }
              className="h-4 w-4 accent-amber-400"
            />
          </label>
        </div>
        {watchSettingsMsg && (
          <div className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3.5 py-2 text-xs text-emerald-200">
            {watchSettingsMsg}
          </div>
        )}
      </section>

      {/* 配置源导入与多源统一聚合池 */}
      <section id="sec-sources" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-medium text-white">TVBox / CatNode 多源统一聚合池</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              支持 CatNode、明文/隐写/AES 加密配置、XBPQ 短剧、JSON/XML/远程 HTTP 与 Python 源，自动解码、转化并跨源去重留档。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {config?.catNodeRunning && (
              <a
                href="/website"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400/15 px-3 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-400/25"
              >
                CatNode 配置中心
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {(config?.sites.length ?? 0) > 0 && (
              <a
                href={api.exportUnifiedSourcesUrl()}
                download
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
              >
                <Download className="h-3.5 w-3.5" />
                导出统一 JSON
              </a>
            )}
            <button
              type="button"
              onClick={() => setShowBatchImport(v => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
            >
              <Plus className="h-3.5 w-3.5" />
              {showBatchImport ? '收起批量导入' : '批量粘贴多条链接'}
            </button>
          </div>
        </div>

        <form onSubmit={e => void handleLoad(e, undefined, 'merge')} className="flex flex-col gap-2.5 sm:flex-row">
          <input
            type="url"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={urlInput}
            onChange={e => setUrlInput(e.target.value)}
            placeholder="https://example.com/index.js.md5 或 TVBox JSON / 加密配置地址"
            className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || !urlInput.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {loading ? '同步中...' : '并入源池'}
          </button>
          <button
            type="button"
            disabled={loading || !urlInput.trim()}
            onClick={() => void handleLoad(undefined, undefined, 'replace')}
            title="仅启用此单一配置源（停用其他已订阅源）"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            仅用此源
          </button>
        </form>

        {/* 批量多行导入 */}
        {showBatchImport && (
          <form onSubmit={handleBatchImport} className="mt-3 space-y-2.5 rounded-xl border border-white/8 bg-black/25 p-3.5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>每行粘贴一个链接（可直接粘贴带中文名称的清单，自动识别 http/https 链接、解码并去重）</span>
            </div>
            <textarea
              rows={5}
              value={batchUrlsInput}
              onChange={e => setBatchUrlsInput(e.target.value)}
              placeholder={'例如：\n魔力云播 https://9280.kstore.vip/cat/index.js.md5\n综合采集 https://szyyds.cn/tv/x.json\n夫子短剧 http://box.ufuzi.com/tv/qq/%E7%9F%AD%E5%89%A7%E9%A2%91%E9%81%93/api.json'}
              className="w-full rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-xs text-white placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBatchImport(false)}
                className="rounded-xl border border-white/10 px-3.5 py-1.5 text-xs text-zinc-400 hover:text-white"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={loading || !batchUrlsInput.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                批量导入并去重
              </button>
            </div>
          </form>
        )}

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

        {/* 已订阅源列表（默认紧凑预览 4 条，支持搜索/状态筛选与定高双列滚动） */}
        {subSummary.all.length > 0 && (
          <div className="mt-5 rounded-xl border border-white/8 bg-black/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSubsExpanded(v => !v)}
                className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-left"
              >
                <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-200">
                  {subsExpanded || subSummary.all.length <= 4 ? (
                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                  )}
                  已接入订阅源 ({subSummary.all.length})
                </span>
                <span className="text-[11px] text-emerald-300/90 tabular-nums">
                  启用 {subSummary.enabledCount}
                </span>
                {subSummary.disabledCount > 0 && (
                  <span className="text-[11px] text-zinc-500 tabular-nums">
                    停用 {subSummary.disabledCount}
                  </span>
                )}
                {subSummary.errorCount > 0 && (
                  <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300 tabular-nums">
                    异常 {subSummary.errorCount}
                  </span>
                )}
                {Boolean(config?.dedupRemovedCount) && (
                  <span className="text-[11px] text-zinc-500 tabular-nums">
                    · 已去重 {config!.dedupRemovedCount} 站
                  </span>
                )}
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                {subSummary.errorCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSubsExpanded(true);
                      setSubsFilter(cur => (cur === 'error' ? 'all' : 'error'));
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                      subsFilter === 'error' && subsExpanded
                        ? 'border-rose-400/45 bg-rose-500/20 text-rose-200'
                        : 'border-rose-400/25 bg-rose-500/10 text-rose-300 hover:bg-rose-500/15'
                    }`}
                  >
                    仅看异常 ({subSummary.errorCount})
                  </button>
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleSyncAllSubscriptions()}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                  全部刷新同步
                </button>
                {subSummary.all.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setSubsExpanded(v => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400/25 bg-amber-400/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/18"
                  >
                    {subsExpanded ? '收起列表' : `展开全部 (${subSummary.all.length})`}
                  </button>
                )}
              </div>
            </div>

            {/* 展开态：搜索框 + 状态筛选胶囊 */}
            {(subsExpanded || subSummary.all.length <= 4) && subSummary.all.length > 4 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <div className="relative min-w-[180px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={subsSearch}
                    onChange={e => setSubsSearch(e.target.value)}
                    placeholder="过滤订阅名称或链接…"
                    className="w-full rounded-lg border border-white/10 bg-black/35 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[11px]">
                  {(
                    [
                      ['all', `全部 ${subSummary.all.length}`],
                      ['enabled', `启用 ${subSummary.enabledCount}`],
                      ['disabled', `停用 ${subSummary.disabledCount}`],
                      ['error', `异常 ${subSummary.errorCount}`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSubsFilter(key)}
                      className={`rounded-lg px-2 py-1 transition tabular-nums ${
                        subsFilter === key
                          ? 'bg-white/14 font-medium text-white'
                          : 'bg-white/[0.03] text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 紧凑双列定高滚动网格 */}
            <div
              className={`mt-2.5 grid grid-cols-1 gap-1.5 lg:grid-cols-2 ${
                subsExpanded ? 'max-h-[400px] overflow-y-auto pr-1' : ''
              }`}
            >
              {(subsExpanded || subSummary.all.length <= 4
                ? subSummary.filtered
                : subSummary.preview
              ).map(sub => {
                const busy = subBusyId === sub.id;
                return (
                  <div
                    key={sub.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border border-white/6 bg-black/30 px-2.5 py-2 text-xs transition ${
                      sub.enabled ? '' : 'opacity-55'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-zinc-100" title={sub.name}>
                          {sub.name}
                        </span>
                        {sub.sourceType && sub.sourceType !== 'unknown' && (
                          <span className="shrink-0 rounded bg-white/8 px-1 py-0.5 text-[10px] text-zinc-300">
                            {sub.sourceType}
                          </span>
                        )}
                        {typeof sub.siteCount === 'number' && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 tabular-nums">
                            {sub.executableCount ?? 0}/{sub.siteCount}站
                          </span>
                        )}
                        {sub.lastError && (
                          <span
                            title={sub.lastError}
                            className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300"
                          >
                            异常
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-500" title={sub.url}>
                        {sub.url}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => void handleSyncSubscription(sub.id)}
                        title="重新拉取同步"
                        aria-label="重新拉取同步"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-amber-300 disabled:opacity-40"
                      >
                        <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => void handleToggleSubscription(sub.id, !sub.enabled)}
                        className={`h-7 rounded-md px-2 text-[11px] font-medium transition ${
                          sub.enabled
                            ? 'bg-emerald-500/15 text-emerald-300 hover:bg-rose-500/20 hover:text-rose-200'
                            : 'border border-white/10 bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {sub.enabled ? '启用' : '停用'}
                      </button>
                      <button
                        type="button"
                        disabled={busy || loading}
                        onClick={() => {
                          if (confirmRemoveSubId !== sub.id) {
                            setConfirmRemoveSubId(sub.id);
                            return;
                          }
                          setConfirmRemoveSubId(null);
                          void handleRemoveSubscription(sub.id);
                        }}
                        title={confirmRemoveSubId === sub.id ? '再次点击确认移除订阅' : '移除订阅'}
                        aria-label={confirmRemoveSubId === sub.id ? '确认移除订阅' : '移除订阅'}
                        className={`inline-flex h-7 items-center justify-center rounded-md transition disabled:opacity-40 ${
                          confirmRemoveSubId === sub.id
                            ? 'bg-rose-500/20 px-1.5 text-[10.5px] font-medium text-rose-200'
                            : 'w-7 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300'
                        }`}
                      >
                        {confirmRemoveSubId === sub.id ? '确认' : <Trash2 className="h-3 w-3" />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {subsExpanded && subSummary.filtered.length === 0 && (
              <p className="py-4 text-center text-xs text-zinc-500">没有匹配的订阅源</p>
            )}

            {!subsExpanded && subSummary.all.length > 4 && (
              <button
                type="button"
                onClick={() => setSubsExpanded(true)}
                className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-white/6 bg-white/[0.02] py-1.5 text-[11px] text-zinc-400 transition hover:border-amber-400/30 hover:bg-white/[0.05] hover:text-amber-200"
              >
                展开查看其余 {subSummary.all.length - 4} 个订阅源（支持搜索与按状态筛选）
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {/* 配置历史（默认收起单行条，自动区分已接入/未接入，支持一键清空） */}
        {historySummary.all.length > 0 && (
          <div className="mt-3 rounded-xl border border-white/6 bg-black/15 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setHistoryExpanded(v => !v)}
                className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200"
              >
                {historyExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                )}
                <span className="font-medium">历史配置地址</span>
                <span className="text-[11px] text-zinc-500 tabular-nums">
                  ({historySummary.all.length} 条
                  {historySummary.unaddedCount < historySummary.all.length
                    ? ` · ${historySummary.unaddedCount} 条未接入`
                    : ''}
                  )
                </span>
              </button>

              <div className="flex items-center gap-1.5">
                {historyExpanded && historySummary.unaddedCount < historySummary.all.length && (
                  <button
                    type="button"
                    onClick={() => setHistoryHideSubscribed(v => !v)}
                    className={`rounded-md px-2 py-0.5 text-[11px] transition ${
                      historyHideSubscribed
                        ? 'bg-amber-400/15 text-amber-200'
                        : 'bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {historyHideSubscribed ? '仅看未接入' : '显示全部'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    if (!confirmClearHistory) {
                      setConfirmClearHistory(true);
                      return;
                    }
                    setConfirmClearHistory(false);
                    await api.clearApiHistory();
                    await queryClient.invalidateQueries({ queryKey: ['config'] });
                  }}
                  onBlur={() => setConfirmClearHistory(false)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition ${
                    confirmClearHistory
                      ? 'bg-rose-500/20 font-medium text-rose-200'
                      : 'text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300'
                  }`}
                >
                  <Trash2 className="h-3 w-3" />
                  {confirmClearHistory ? '确认清空' : '清空历史'}
                </button>
              </div>
            </div>

            {historyExpanded && (
              <div className="mt-2.5">
                {historySummary.all.length > 6 && (
                  <div className="relative mb-2">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={historySearch}
                      onChange={e => setHistorySearch(e.target.value)}
                      placeholder="搜索历史地址…"
                      className="w-full rounded-lg border border-white/10 bg-black/35 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
                    />
                  </div>
                )}

                {historySummary.filtered.length === 0 ? (
                  <p className="py-3 text-center text-xs text-zinc-500">
                    {historySearch ? '没有匹配的历史地址' : '所有历史地址均已接入订阅池'}
                  </p>
                ) : (
                  <div className="grid max-h-[240px] grid-cols-1 gap-1.5 overflow-y-auto pr-1 lg:grid-cols-2">
                    {historySummary.filtered.map(histUrl => {
                      const alreadyIn = subSummary.urlSet.has(histUrl.trim().toLowerCase());
                      return (
                        <div
                          key={histUrl}
                          className="flex items-center justify-between gap-2 rounded-lg border border-white/6 bg-black/25 px-2.5 py-1 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => void handleLoad(undefined, histUrl, 'merge')}
                            className="min-w-0 flex-1 truncate py-1 text-left font-mono text-[11px] text-zinc-300 hover:text-amber-300"
                            title={`${histUrl}（点击并入多源池）`}
                          >
                            {histUrl}
                          </button>
                          {alreadyIn && (
                            <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                              已接入
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              await api.removeApiHistory(histUrl);
                              await queryClient.invalidateQueries({ queryKey: ['config'] });
                            }}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300"
                            title="移除"
                            aria-label="移除历史地址"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 浏览器直连加速扩展（Chrome / Edge MV3，0 服务器流量） */}
      <DirectPlayExtensionSection />

      {/* Android JAR 桥接（无头模拟器状态监控与启停） */}
      <JarBridgeSection />

      {/* 站点管理与健康度体检 */}
      <SiteManagerSection
        sites={config?.sites ?? []}
        disabledKeys={config?.disabledSiteKeys ?? []}
        pinnedKeys={config?.pinnedSiteKeys ?? []}
      />

      {/* TMDB 刮削设置 */}
      <section id="sec-tmdb" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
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

      {/* 多平台权威评分设置 */}
      <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Star className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-base font-medium text-white">多平台权威评分与直达外链</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                详情页默认免 Key 自动展示 TMDB、IMDb、豆瓣、烂番茄，并按题材自动补充 Metacritic（电影）与 Bangumi / AniList（动画）。填写免费 API Key 可进一步增强稳定性与 Letterboxd 评分。
              </p>
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={ratingsEnabled}
              onChange={e => setRatingsEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            启用多平台评分
          </label>
        </div>

        <form onSubmit={handleSaveRatings} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">
                MDBList API Key（可选，免费 Key 一次拿 IMDb / 烂番茄 / MTC / Letterboxd）
              </span>
              <input
                type="text"
                value={mdblistApiKey}
                onChange={e => setMdblistApiKey(e.target.value)}
                placeholder="可选：在 mdblist.com 免费申请"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">
                OMDb API Key（可选，免费 Key 补充 IMDb / 烂番茄 / Metacritic）
              </span>
              <input
                type="text"
                value={omdbApiKey}
                onChange={e => setOmdbApiKey(e.target.value)}
                placeholder="可选：在 omdbapi.com 免费申请"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-zinc-500">
              已缓存 {ratingsSettings?.cachedCount ?? 0} 部作品的外部评分（有效期 7 天）
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={ratingsBusy}
                onClick={() => void handleClearRatingsCache()}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                清空评分缓存
              </button>
              <button
                type="submit"
                disabled={ratingsBusy}
                className="rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                保存设置
              </button>
            </div>
          </div>

          {ratingsMsg && (
            <div
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                ratingsMsg.type === 'ok'
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              {ratingsMsg.text}
            </div>
          )}
        </form>
      </section>

      {/* PanSou 独立网盘聚合搜索设置 */}
      <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-base font-medium text-white">PanSou 独立网盘聚合搜索（追新剧推荐）</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                对接自建或外部 PanSou API，聚合夸克/百度网盘资源并直接复用本站 0 流量网盘直连解析，当天新剧往往最快出片。
              </p>
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={panSouEnabled}
              onChange={e => setPanSouEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            启用 PanSou 搜索
          </label>
        </div>

        <form onSubmit={handleSavePanSou} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">PanSou 服务地址</span>
              <input
                type="text"
                value={panSouBaseUrl}
                onChange={e => setPanSouBaseUrl(e.target.value)}
                placeholder="http://pansou:8888"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">Bearer Token（可选，未开认证可留空）</span>
              <input
                type="password"
                value={panSouToken}
                onChange={e => setPanSouToken(e.target.value)}
                placeholder="留空或填写 JWT Token"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">认证用户名（可选）</span>
              <input
                type="text"
                value={panSouUsername}
                onChange={e => setPanSouUsername(e.target.value)}
                placeholder="AUTH_ENABLED=true 时填写"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-zinc-400">认证密码（可选）</span>
              <input
                type="password"
                value={panSouPassword}
                onChange={e => setPanSouPassword(e.target.value)}
                placeholder="AUTH_ENABLED=true 时填写"
                className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-300">
              <span className="text-zinc-400">直连网盘：</span>
              {[
                { id: 'quark', label: '夸克网盘' },
                { id: 'baidu', label: '百度网盘' },
              ].map(opt => (
                <label key={opt.id} className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={panSouClouds.includes(opt.id)}
                    onChange={() => handleTogglePanSouCloud(opt.id)}
                    className="h-3.5 w-3.5 accent-amber-400"
                  />
                  {opt.label}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={panSouBusy}
                onClick={() => void handleTestPanSou()}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs text-zinc-200 hover:bg-white/12 disabled:opacity-50"
              >
                测试连接
              </button>
              <button
                type="submit"
                disabled={panSouBusy}
                className="rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                保存 PanSou 设置
              </button>
            </div>
          </div>
          {panSouMsg && (
            <div
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                panSouMsg.type === 'ok'
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              {panSouMsg.text}
            </div>
          )}
        </form>
      </section>

      {/* AI 辅助分集匹配设置（对应 iOS AIMatchSettings） */}
      <section className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-zinc-500">
              已缓存 {aiSettings?.cachedCount ?? 0} 组 AI 分集匹配结果
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={aiBusy}
                onClick={() => void handleClearAiCache()}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                清空 AI 缓存
              </button>
              <button
                type="button"
                disabled={aiBusy}
                onClick={() => void handleTestAi()}
                className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs text-zinc-200 hover:bg-white/12 disabled:opacity-50"
              >
                测试连接
              </button>
              <button
                type="submit"
                disabled={aiBusy}
                className="rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                保存 AI 设置
              </button>
            </div>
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

      {/* 弹幕设置 */}
      <section id="sec-danmaku" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquareText className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-base font-medium text-white">弹幕库与默认设置</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                支持自动多维评分匹配、同剧记忆锁定，也可配置多个自定义/备选弹幕 API（兼容弹弹play / danmu_api）随时切换。
              </p>
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={dmEnabled}
              onChange={e => setDmEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            默认开启弹幕
          </label>
        </div>

        <form onSubmit={handleSaveDanmaku} className="space-y-4">
          {/* 首选弹幕库策略 */}
          <div className="rounded-xl border border-white/8 bg-black/20 p-3.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-200">默认弹幕库策略</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={dmTestingId !== null || !sysInfo?.catNodeRunning}
                  onClick={() => void handleTestDanmakuSource({ key: 'catnode', sourceId: 'catnode' })}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/10 disabled:opacity-40"
                >
                  {dmTestingId === 'catnode' ? '测试中...' : '测试 CatNode'}
                </button>
                <button
                  type="button"
                  disabled={dmTestingId !== null}
                  onClick={() => void handleTestDanmakuSource({ key: 'public', sourceId: 'public' })}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/10 disabled:opacity-40"
                >
                  {dmTestingId === 'public' ? '测试中...' : '测试公共库'}
                </button>
              </div>
            </div>
            <select
              value={dmActiveSourceId}
              onChange={e => setDmActiveSourceId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white focus:border-amber-400/60 focus:outline-none"
            >
              <option value="auto" className="bg-zinc-900">
                自动（优先已启用的自定义弹幕库 → CatNode 内置 → 公共弹幕库）
              </option>
              <option value="catnode" className="bg-zinc-900">
                CatNode 内置弹幕库{sysInfo?.catNodeRunning ? '（运行中）' : '（未运行）'}
              </option>
              <option value="public" className="bg-zinc-900">
                公共弹幕库 (logvardanmu.konfan.cn)
              </option>
              {dmCustomSources.map(src => (
                <option key={src.id} value={src.id} className="bg-zinc-900">
                  自定义：{src.name}（{src.apiBase}）{src.enabled ? '' : ' [已停用]'}
                </option>
              ))}
            </select>
          </div>

          {/* 自定义 / 备选弹幕库列表 */}
          <div className="space-y-2.5 rounded-xl border border-white/8 bg-black/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-medium text-zinc-200">
                自定义 / 备选弹幕库（{dmCustomSources.length}）
              </span>
              <span className="text-[11px] text-zinc-500">
                添加后可在播放页弹幕弹窗里随时切换
              </span>
            </div>

            {dmCustomSources.length > 0 && (
              <div className="space-y-1.5">
                {dmCustomSources.map(src => (
                  <div
                    key={src.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/8 bg-black/30 px-3 py-2 text-xs"
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={src.enabled}
                        onChange={() => handleToggleDanmakuSource(src.id)}
                        className="h-3.5 w-3.5 shrink-0 accent-amber-400"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-white">{src.name}</span>
                          {dmActiveSourceId === src.id && (
                            <span className="shrink-0 rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                              当前首选
                            </span>
                          )}
                        </div>
                        <p className="truncate text-[11px] text-zinc-500">{src.apiBase}</p>
                      </div>
                    </label>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {dmActiveSourceId !== src.id && src.enabled && (
                        <button
                          type="button"
                          onClick={() => setDmActiveSourceId(src.id)}
                          className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-300 hover:border-amber-400/40 hover:text-amber-200"
                        >
                          设为首选
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={dmTestingId !== null}
                        onClick={() =>
                          void handleTestDanmakuSource({ key: src.id, apiBase: src.apiBase })
                        }
                        className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10 disabled:opacity-40"
                      >
                        {dmTestingId === src.id ? '测试中...' : '测试'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveDanmakuSource(src.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300"
                        title="移除此弹幕库"
                        aria-label="移除此弹幕库"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[140px_1fr_auto]">
              <input
                type="text"
                value={dmNewName}
                onChange={e => setDmNewName(e.target.value)}
                placeholder="名称（如 自建 danmu_api）"
                className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
              <input
                type="url"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={dmNewUrl}
                onChange={e => setDmNewUrl(e.target.value)}
                placeholder="https://your-danmu-api.example.com"
                className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddDanmakuSource}
                disabled={!dmNewUrl.trim()}
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-white/12 bg-white/10 px-3.5 py-2 text-xs font-medium text-white hover:bg-white/15 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                添加备选
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block text-xs">
              <div className="mb-1 flex justify-between text-zinc-400">
                <span>默认透明度</span>
                <span className="text-zinc-200 tabular-nums">{Math.round(dmOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={dmOpacity}
                onChange={e => setDmOpacity(Number(e.target.value))}
                className="w-full accent-amber-400"
              />
            </label>

            <label className="block text-xs">
              <div className="mb-1 flex justify-between text-zinc-400">
                <span>默认字号</span>
                <span className="text-zinc-200 tabular-nums">{dmFontSize}px</span>
              </div>
              <input
                type="range"
                min={14}
                max={36}
                step={1}
                value={dmFontSize}
                onChange={e => setDmFontSize(Number(e.target.value))}
                className="w-full accent-amber-400"
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block text-zinc-400">显示区域</span>
              <select
                value={dmArea}
                onChange={e => setDmArea(Number(e.target.value))}
                className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-400/60 focus:outline-none"
              >
                <option value={25}>1/4 屏</option>
                <option value={50}>半屏</option>
                <option value={75}>3/4 屏</option>
                <option value={100}>全屏</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-zinc-500">
              已记住 {danmakuSettings?.bindingCount ?? 0} 部作品的手动弹幕锁定
            </span>
            <div className="flex items-center gap-2">
              {(danmakuSettings?.bindingCount ?? 0) > 0 && (
                <button
                  type="button"
                  disabled={dmBusy}
                  onClick={() => void handleClearDanmakuBindings()}
                  className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
                >
                  清空匹配记忆
                </button>
              )}
              <button
                type="submit"
                disabled={dmBusy}
                className="rounded-xl bg-amber-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                保存弹幕设置
              </button>
            </div>
          </div>
          {dmMsg && (
            <div
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                dmMsg.type === 'ok'
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
              }`}
            >
              {dmMsg.text}
            </div>
          )}
        </form>
      </section>

      {/* 网络直播配置 */}
      <LiveSettingsSection />

      {/* 数据备份与恢复 */}
      <section id="sec-backup" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-amber-400" />
            <div>
              <h2 className="text-base font-medium text-white">数据备份与恢复</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                导出或导入配置源历史、观看历史、收藏、TMDB/分集手动覆盖、站点偏好与弹幕设置。
                {sysInfo?.passwordEnabled && '此备份不含账号数据库和成员资料，可能包含第三方密钥，请妥善保管。'}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <a
            href="/api/backup/export"
            download
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 sm:h-9"
          >
            <Download className="h-3.5 w-3.5" />
            导出备份 JSON
          </a>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-black/25 p-1 text-xs">
              <button
                type="button"
                onClick={() => setImportMode('merge')}
                className={`h-8 rounded-lg px-2.5 transition sm:h-7 ${
                  importMode === 'merge' ? 'bg-white/15 font-medium text-white' : 'text-zinc-400'
                }`}
              >
                合并导入
              </button>
              <button
                type="button"
                onClick={() => setImportMode('replace')}
                className={`h-8 rounded-lg px-2.5 transition sm:h-7 ${
                  importMode === 'replace' ? 'bg-rose-500/25 font-medium text-rose-200' : 'text-zinc-400'
                }`}
              >
                覆盖导入
              </button>
            </div>

            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              onChange={e => void handleImportFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => importInputRef.current?.click()}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.06] px-4 text-xs font-medium text-zinc-100 transition hover:bg-white/12 disabled:opacity-50 sm:h-9 sm:flex-none"
            >
              {backupBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              选择备份文件导入
            </button>
          </div>
        </div>

        {pendingReplaceFile && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-400/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
            <span>
              覆盖导入「{pendingReplaceFile.name}」将替换现有历史、收藏与设置，确认继续吗？
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingReplaceFile(null)}
                className="h-8 rounded-lg border border-white/15 px-3 text-xs text-zinc-200 hover:bg-white/10"
              >
                取消
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => {
                  const f = pendingReplaceFile;
                  setPendingReplaceFile(null);
                  void executeImportFile(f, 'replace');
                }}
                className="h-8 rounded-lg bg-rose-500 px-3 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
              >
                确认覆盖
              </button>
            </div>
          </div>
        )}

        {backupMsg && (
          <div
            className={`mt-3 rounded-xl border px-3.5 py-2 text-xs ${
              backupMsg.type === 'ok'
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
            }`}
          >
            {backupMsg.text}
          </div>
        )}
      </section>

      {/* 本机缓存与离线存储管理 */}
      <ClientCacheSection />

      {/* Mac mini 服务器状态 */}
      <section id="sec-status" className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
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
              服务端媒体代理 / 转码：
              <span className="text-emerald-300">已禁用（纯前端 0 VPS 媒体流量）</span>
            </p>
          </div>

          <div className="rounded-xl border border-white/6 bg-black/25 p-3.5">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              CatNode 与站点状态
            </div>
            <p className="mt-2 text-sm font-medium text-white">
              已加载 {config?.sites.length ?? 0} 个站点
              {(config?.parses.length ?? 0) > 0 ? ` · ${config!.parses.length} 个解析接口` : ''}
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
            <div className="mt-2 space-y-1.5 text-xs text-zinc-200">
              {(sysInfo?.lanUrls.length ?? 0) > 0 ? (
                sysInfo!.lanUrls.map(u => (
                  <div key={u} className="flex items-center justify-between gap-2">
                    <p className="min-w-0 break-all font-mono text-amber-200">{u}</p>
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(u).then(ok => {
                          if (ok) {
                            setCopiedLanUrl(u);
                            setTimeout(() => setCopiedLanUrl(null), 1800);
                          }
                        });
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[11px] text-zinc-300 hover:bg-white/10"
                    >
                      {copiedLanUrl === u ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          复制
                        </>
                      )}
                    </button>
                  </div>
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
              {sysInfo?.passwordEnabled ? '已开启账号登录' : '未开启账号登录（仅建议局域网使用）'}
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              {sysInfo?.passwordEnabled ? (
                <Link to="/account" className="text-amber-300 hover:underline">修改密码或管理成员</Link>
              ) : <>设置环境变量 <code className="text-zinc-200">TVBOX_PASSWORD</code> 初始化管理员。</>}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
