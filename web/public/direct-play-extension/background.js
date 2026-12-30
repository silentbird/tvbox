/* CineBox Direct-Play Extension Background Service Worker (MV3) */

const ALLOWED_REQUEST_HEADERS = new Set([
  'user-agent',
  'cookie',
  'referer',
  'origin',
  'authorization',
  'accept',
]);

const SLOTS_PER_TAB = 32;

function ruleIdForTab(tabId, slot = 0) {
  const safeSlot = Math.abs(Number(slot) || 0) % SLOTS_PER_TAB;
  return (Math.abs(Number(tabId) || 1) % 10000) * SLOTS_PER_TAB + 1000 + safeSlot;
}

/** 根据目标视频域名补齐网盘与直播平台常见的 302 跳转同系域名 */
function expandRequestDomains(hostname) {
  const host = String(hostname || '').toLowerCase();
  const domains = new Set([host]);

  if (host.endsWith('baidupcs.com') || host.endsWith('baidu.com')) {
    domains.add('baidupcs.com');
    domains.add('pcs.baidu.com');
    domains.add('pan.baidu.com');
  } else if (host.endsWith('quark.cn')) {
    domains.add('quark.cn');
  } else if (host.endsWith('uc.cn')) {
    domains.add('uc.cn');
  } else if (host.endsWith('alipan.com') || host.endsWith('aliyundrive.net')) {
    domains.add('alipan.com');
    domains.add('aliyundrive.net');
  } else if (host.endsWith('115.com') || host.endsWith('115cdn.net')) {
    domains.add('115.com');
    domains.add('115cdn.net');
  } else if (host.endsWith('189.cn') || host.endsWith('ctyunxs.cn')) {
    domains.add('189.cn');
    domains.add('ctyunxs.cn');
  } else if (
    host.endsWith('123pan.com') ||
    host.endsWith('123pan.cn') ||
    host.endsWith('123684.com') ||
    host.endsWith('123952.com')
  ) {
    domains.add('123pan.com');
    domains.add('123pan.cn');
    domains.add('123684.com');
    domains.add('123952.com');
  } else if (host.endsWith('139.com')) {
    domains.add('139.com');
  } else if (
    host.endsWith('bilivideo.com') ||
    host.endsWith('bilivideo.cn') ||
    host.endsWith('hdslb.com')
  ) {
    domains.add('bilivideo.com');
    domains.add('bilivideo.cn');
    domains.add('hdslb.com');
  } else if (
    host.endsWith('huya.com') ||
    host.endsWith('msstatic.com') ||
    host.endsWith('hycdn.cn')
  ) {
    domains.add('huya.com');
    domains.add('msstatic.com');
    domains.add('hycdn.cn');
  } else if (
    host.endsWith('douyucdn.cn') ||
    host.endsWith('douyucdn2.cn') ||
    host.endsWith('douyu.com')
  ) {
    domains.add('douyucdn.cn');
    domains.add('douyucdn2.cn');
    domains.add('douyu.com');
  } else if (host.endsWith('cdndm5.com')) {
    domains.add('cdndm5.com');
  } else if (host.endsWith('komiic.cc')) {
    domains.add('komiic.cc');
  } else if (host.endsWith('5um.net')) {
    domains.add('5um.net');
  } else if (host.endsWith('dogemanga.com')) {
    domains.add('dogemanga.com');
  } else if (host.endsWith('mangabz.com')) {
    domains.add('mangabz.com');
  }

  return Array.from(domains);
}

async function applyTabRule(tabId, rawUrl, headers, pageOrigin, slot = 0) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的视频地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http/https 视频地址');
  }

  const ruleId = ruleIdForTab(tabId, slot);
  const requestHeaders = [];
  const providedHeaders = new Set();
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (typeof v !== 'string') continue;
      const lower = k.toLowerCase().trim();
      if (!ALLOWED_REQUEST_HEADERS.has(lower)) continue;
      const cleanVal = v.replace(/\r?\n/g, '').trim();
      if (!cleanVal) continue;
      providedHeaders.add(lower);
      requestHeaders.push({
        header: k.trim(),
        operation: 'set',
        value: cleanVal,
      });
    }
  }

  // 清除浏览器自动附带的站点 Referer / Origin / Cookie（如 baidupcs.com 见非空第三方 Referer 会直接 403）
  if (!providedHeaders.has('referer')) {
    requestHeaders.push({ header: 'Referer', operation: 'remove' });
  }
  if (!providedHeaders.has('origin')) {
    requestHeaders.push({ header: 'Origin', operation: 'remove' });
  }
  if (!providedHeaders.has('cookie')) {
    requestHeaders.push({ header: 'Cookie', operation: 'remove' });
  }

  const allowOrigin =
    typeof pageOrigin === 'string' && /^https?:\/\//i.test(pageOrigin) ? pageOrigin : '*';
  const responseHeaders = [
    { header: 'Access-Control-Allow-Origin', operation: 'set', value: allowOrigin },
    ...(allowOrigin !== '*'
      ? [{ header: 'Access-Control-Allow-Credentials', operation: 'set', value: 'true' }]
      : []),
    { header: 'Access-Control-Allow-Methods', operation: 'set', value: 'GET, HEAD, OPTIONS' },
    {
      header: 'Access-Control-Allow-Headers',
      operation: 'set',
      value: 'Range, Content-Type, Accept, Authorization',
    },
    {
      header: 'Access-Control-Expose-Headers',
      operation: 'set',
      value: 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
    },
  ];

  const requestDomains = expandRequestDomains(parsed.hostname);
  const action = {
    type: 'modifyHeaders',
    responseHeaders,
  };
  if (requestHeaders.length > 0) {
    action.requestHeaders = requestHeaders;
  }

  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [
      {
        id: ruleId,
        priority: 1,
        action,
        condition: {
          tabIds: [tabId],
          requestDomains,
          resourceTypes: ['media', 'xmlhttprequest', 'image', 'other'],
        },
      },
    ],
  });

  return { ruleId, domains: requestDomains };
}

async function clearTabRule(tabId, slot) {
  const removeRuleIds =
    typeof slot === 'number' && Number.isFinite(slot)
      ? [ruleIdForTab(tabId, slot)]
      : Array.from({ length: SLOTS_PER_TAB }, (_, i) => ruleIdForTab(tabId, i));
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds,
    addRules: [],
  });
}

function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !h ||
      h === 'localhost' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.localhost') ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchPublicHtml(rawUrl, referer) {
  if (!isSafePublicUrl(rawUrl)) {
    throw new Error('仅支持抓取公网 HTTP(S) 页面');
  }
  const headers = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
  if (typeof referer === 'string' && isSafePublicUrl(referer)) {
    headers.Referer = referer;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(rawUrl, {
      method: 'GET',
      credentials: 'omit',
      headers,
      signal: controller.signal,
    });
    const text = (await res.text()).slice(0, 2 * 1024 * 1024);
    return { status: res.status, url: res.url || rawUrl, text };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender?.tab?.id;
  if (typeof tabId !== 'number') {
    sendResponse({ ok: false, error: '缺少 tabId' });
    return false;
  }

  if (message?.action === 'APPLY_RULE') {
    applyTabRule(tabId, message.url, message.headers, message.pageOrigin, message.slot)
      .then(res => sendResponse({ ok: true, ...res }))
      .catch(err => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (message?.action === 'CLEAR_RULE') {
    clearTabRule(tabId, message.slot)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (message?.action === 'FETCH_HTML') {
    fetchPublicHtml(message.url, message.referer)
      .then(res => sendResponse({ ok: true, ...res }))
      .catch(err => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener(tabId => {
  void clearTabRule(tabId).catch(() => {});
});
