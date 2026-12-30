/* CineBox Direct-Play Extension Content Bridge */
(() => {
  const VERSION = '1.0.4';
  const REQ_CHANNEL = 'cinebox-direct-ext-req';
  const RES_CHANNEL = 'cinebox-direct-ext-res';

  try {
    document.documentElement.dataset.cineboxDirectExt = VERSION;
    window.dispatchEvent(new CustomEvent('cinebox-direct-ext-ready', { detail: { version: VERSION } }));
  } catch {
    // ignore
  }

  function reply(reqId, payload) {
    window.postMessage({ channel: RES_CHANNEL, reqId, ...payload }, window.location.origin);
  }

  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== REQ_CHANNEL || !data.reqId) return;

    if (data.action === 'PING') {
      reply(data.reqId, { ok: true, version: VERSION });
      return;
    }

    if (
      data.action === 'APPLY_RULE' ||
      data.action === 'CLEAR_RULE' ||
      data.action === 'FETCH_HTML'
    ) {
      try {
        chrome.runtime.sendMessage(
          {
            action: data.action,
            url: data.url,
            headers: data.headers,
            referer: data.referer,
            slot: data.slot,
            pageOrigin: window.location.origin,
          },
          response => {
            const lastErr = chrome.runtime.lastError;
            if (lastErr) {
              reply(data.reqId, { ok: false, error: lastErr.message || '扩展后台未响应' });
              return;
            }
            reply(data.reqId, response || { ok: false, error: '扩展返回空响应' });
          },
        );
      } catch (err) {
        reply(data.reqId, {
          ok: false,
          error: err instanceof Error ? err.message : '无法通信',
        });
      }
    }
  });

  // 页面卸载或离开时自动清理当前标签页的临时注入规则
  window.addEventListener('pagehide', () => {
    try {
      chrome.runtime.sendMessage({ action: 'CLEAR_RULE' });
    } catch {
      // ignore
    }
  });
})();
