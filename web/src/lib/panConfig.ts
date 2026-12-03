import {
  detectPanProviderFromFlag,
  detectPanProviderFromUrlOrToken,
  type PanProvider,
} from './sourceRanking';

export interface PanQrOption {
  /** CatNode /website/api/login/start 的 provider 参数 */
  id: string;
  label: string;
  hint: string;
}

export interface PanManualField {
  key: string;
  label: string;
  placeholder: string;
  /** CatNode 保存接口，PUT JSON { value } 或 account/password 特殊格式 */
  endpoint: string;
  kind: 'single-value' | 'pan123-account';
  multiline?: boolean;
}

export interface PanConfigMeta {
  provider: PanProvider;
  name: string;
  shortLabel: string;
  /** CatNode /website/api/status -> data.providers[catNodeKey] */
  catNodeKey: string | null;
  aliasesHint?: string;
  qrOptions: PanQrOption[];
  manualFields: PanManualField[];
  /** 仅在 /website 支持短信/特殊登录时的引导说明 */
  websiteOnlyHint?: string;
}

export const PAN_CONFIG_LIST: PanConfigMeta[] = [
  {
    provider: 'baidu',
    name: '百度网盘',
    shortLabel: '百度',
    catNodeKey: 'baidu',
    aliasesHint: '线路常写作「百度 / 度盘 / 嘟嘟」',
    qrOptions: [
      {
        id: 'baidu',
        label: '百度网盘 App 扫码',
        hint: '打开手机百度网盘 App 扫一扫，确认后自动保存 Cookie',
      },
    ],
    manualFields: [
      {
        key: 'cookie',
        label: '百度网盘 Cookie',
        placeholder: '粘贴包含 BDUSS / STOKEN 的完整 Cookie',
        endpoint: '/website/api/credential/baidu/cookie',
        kind: 'single-value',
        multiline: true,
      },
    ],
  },
  {
    provider: 'quark',
    name: '夸克网盘',
    shortLabel: '夸克',
    catNodeKey: 'quark',
    aliasesHint: '线路常写作「夸克 / 夸父」',
    qrOptions: [
      {
        id: 'quark',
        label: '夸克 App 扫码',
        hint: '打开手机夸克 App 扫一扫，确认后自动保存 Cookie',
      },
    ],
    manualFields: [
      {
        key: 'cookie',
        label: '夸克网盘 Cookie',
        placeholder: '粘贴夸克网页版 Cookie（含 __pus / __puus）',
        endpoint: '/website/api/credential/quark/cookie',
        kind: 'single-value',
        multiline: true,
      },
    ],
  },
  {
    provider: 'uc',
    name: 'UC 网盘',
    shortLabel: 'UC',
    catNodeKey: 'uc',
    aliasesHint: '线路常写作「UC / 优视 / 优汐」',
    qrOptions: [
      {
        id: 'ucCookie',
        label: 'UC 浏览器扫码（Cookie）',
        hint: '打开手机 UC 浏览器扫码，获取常规播放 Cookie',
      },
      {
        id: 'ucToken',
        label: 'UC TV 扫码（Token）',
        hint: '获取不限速 / TV 端 Token（可选）',
      },
    ],
    manualFields: [
      {
        key: 'cookie',
        label: 'UC Cookie',
        placeholder: '粘贴 UC 网盘 Cookie',
        endpoint: '/website/api/credential/uc/cookie',
        kind: 'single-value',
        multiline: true,
      },
      {
        key: 'token',
        label: 'UC TV Token（可选）',
        placeholder: '粘贴 UC TV Token',
        endpoint: '/website/api/credential/uc/token',
        kind: 'single-value',
      },
    ],
  },
  {
    provider: '115',
    name: '115 网盘',
    shortLabel: '115',
    catNodeKey: 'pan115',
    qrOptions: [
      {
        id: 'pan115',
        label: '115 App 扫码',
        hint: '打开手机 115 App 扫码确认登录',
      },
    ],
    manualFields: [
      {
        key: 'cookie',
        label: '115 Cookie',
        placeholder: '粘贴 UID=...; CID=...; SEID=...; KID=...',
        endpoint: '/website/api/pan115/cookie',
        kind: 'single-value',
        multiline: true,
      },
    ],
  },
  {
    provider: 'tianyi',
    name: '天翼云盘',
    shortLabel: '天翼',
    catNodeKey: 'pan189',
    aliasesHint: '线路常写作「天翼 / 天意 / 189云」',
    qrOptions: [
      {
        id: 'pan189',
        label: '天翼云盘 App 扫码',
        hint: '打开天翼云盘 App 扫码确认登录',
      },
    ],
    manualFields: [
      {
        key: 'cookie',
        label: '天翼云盘 Cookie',
        placeholder: '粘贴天翼云盘 Cookie',
        endpoint: '/website/api/pan189/cookie',
        kind: 'single-value',
        multiline: true,
      },
    ],
  },
  {
    provider: '123',
    name: '123 云盘',
    shortLabel: '123盘',
    catNodeKey: 'pan123',
    qrOptions: [],
    manualFields: [
      {
        key: 'account',
        label: '123 云盘账号与密码',
        placeholder: '输入手机号/邮箱及密码',
        endpoint: '/website/api/pan123/account',
        kind: 'pan123-account',
      },
    ],
  },
  {
    provider: 'yidong',
    name: '移动云盘',
    shortLabel: '移动',
    catNodeKey: 'new139',
    aliasesHint: '线路常写作「移动 / 和彩云 / 139云」',
    qrOptions: [],
    manualFields: [],
    websiteOnlyHint: '移动云盘需要手机号短信验证码登录，请点击下方按钮前往配置中心完成授权。',
  },
  {
    provider: 'xunlei',
    name: '迅雷云盘',
    shortLabel: '迅雷',
    catNodeKey: 'thunder',
    qrOptions: [],
    manualFields: [],
    websiteOnlyHint: '迅雷云盘需要手机号验证码或完整配置登录，请点击下方按钮前往配置中心完成授权。',
  },
  {
    provider: 'guangya',
    name: '光鸭网盘',
    shortLabel: '光鸭',
    catNodeKey: 'guangya',
    qrOptions: [
      {
        id: 'guangya',
        label: '光鸭 App 扫码',
        hint: '打开光鸭 App 扫码确认登录',
      },
    ],
    manualFields: [],
  },
  {
    provider: 'ali',
    name: '阿里云盘',
    shortLabel: '阿里',
    catNodeKey: null,
    aliasesHint: '线路常写作「阿里 / 阿狸」',
    qrOptions: [],
    manualFields: [],
    websiteOnlyHint: '阿里云盘当前需在配置中心或更换夸克 / 百度 / UC 等其他网盘线路观看。',
  },
];

export const PAN_CONFIG_MAP: Partial<Record<PanProvider, PanConfigMeta>> = {
  other_pan: {
    provider: 'other_pan',
    name: '网盘',
    shortLabel: '网盘',
    catNodeKey: null,
    qrOptions: [],
    manualFields: [],
    websiteOnlyHint: '可在 CatNode 配置中心统一管理各网盘授权与 Cookie。',
  },
};
for (const item of PAN_CONFIG_LIST) {
  PAN_CONFIG_MAP[item.provider] = item;
}

const PAN_AUTH_ERROR_RE =
  /超时扫码|未扫码|扫码授权|扫码登录|未授权|授权失败|授权过期|授权失效|未配置|没有配置|请先配置|未登录|请先登录|登录失效|登录过期|登录超时|重新登录|cookie|token|bduss|认证失败|身份验证|需要登录|网盘配置|云盘配置|配置中心/i;

export function isPanAuthError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) return false;
  return PAN_AUTH_ERROR_RE.test(errorMessage);
}

function tryDecodeBase64JsonPrefix(raw: string): string {
  if (!raw || raw.length > 4096 || !raw.startsWith('eyJ')) return '';
  try {
    return atob(raw.replace(/-/g, '+').replace(/_/g, '/')).slice(0, 512);
  } catch {
    return '';
  }
}

export interface PlayPanDiagnosis {
  provider: PanProvider | null;
  meta: PanConfigMeta | null;
  isAuthError: boolean;
}

/**
 * 结合线路名、剧集 URL/JSON 载荷、站点名与报错文本，识别当前线路对应的网盘及是否属于未配置/未授权报错。
 */
export function diagnosePlayPanError(input: {
  flagName?: string;
  episodeUrl?: string;
  vodId?: string;
  siteKey?: string;
  siteName?: string;
  errorMessage?: string | null;
}): PlayPanDiagnosis {
  const { flagName = '', episodeUrl = '', vodId = '', siteKey = '', siteName = '', errorMessage = '' } = input;
  const authError = isPanAuthError(errorMessage);

  // 1) 线路名优先级最高（如 "嘟嘟原3" -> baidu, "夸父原1" -> quark）
  let provider = detectPanProviderFromFlag(flagName);

  // 2) 检查剧集 URL / base64 JSON / 原始 JSON 载荷
  if (!provider || provider === 'other_pan') {
    const decoded = tryDecodeBase64JsonPrefix(episodeUrl);
    const fromUrl = detectPanProviderFromUrlOrToken([vodId, episodeUrl, decoded].join(' '));
    if (fromUrl) provider = fromUrl;
  }

  // 3) 检查报错文案本身是否提到了具体网盘
  if (!provider || provider === 'other_pan') {
    const fromErr = detectPanProviderFromFlag(errorMessage || '');
    if (fromErr && fromErr !== 'other_pan') provider = fromErr;
  }

  // 4) 兜底检查站点名/key（排除非网盘站）
  if (!provider && !/云播|秒播|采集|动漫|哔哩/.test(siteName)) {
    provider = detectPanProviderFromFlag(`${siteName} ${siteKey}`);
  }

  const meta = provider ? PAN_CONFIG_MAP[provider] ?? null : null;
  return {
    provider,
    meta,
    isAuthError: authError,
  };
}
