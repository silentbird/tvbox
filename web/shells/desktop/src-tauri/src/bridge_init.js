(function () {
  var APP_VERSION = '__APP_VERSION__';
  if (window.__CINEBOX_DESKTOP__ && window.__CINEBOX_DESKTOP__.updater) {
    return;
  }

  var LOCAL_PROXY_BASE_URL = '__LOCAL_PROXY_BASE_URL__';
  var listeners = new Set();
  var updaterListeners = new Set();

  function tauriInvoke(cmd, args) {
    var invoker =
      (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function'
        ? window.__TAURI_INTERNALS__.invoke
        : null) ||
      (window.__TAURI__ &&
      window.__TAURI__.core &&
      typeof window.__TAURI__.core.invoke === 'function'
        ? window.__TAURI__.core.invoke
        : null);
    if (!invoker) {
      return Promise.reject(new Error('Tauri IPC bridge unavailable'));
    }
    return invoker(cmd, args || {});
  }

  function ensureTransparentStyle() {
    if (document.getElementById('cinebox-desktop-mpv-style')) return;
    var style = document.createElement('style');
    style.id = 'cinebox-desktop-mpv-style';
    style.textContent =
      'html.cinebox-mpv-active, html.cinebox-mpv-active body { background: transparent !important; background-color: transparent !important; }';
    (document.head || document.documentElement).appendChild(style);
  }

  function setMpvStageActive(active) {
    try {
      if (!document.documentElement) return;
      ensureTransparentStyle();
      if (active) {
        document.documentElement.classList.add('cinebox-mpv-active');
      } else {
        document.documentElement.classList.remove('cinebox-mpv-active');
      }
    } catch (_) {}
  }

  window.__CINEBOX_DESKTOP_DISPATCH__ = function (ev) {
    if (!ev || typeof ev !== 'object') return;
    listeners.forEach(function (cb) {
      try {
        cb(ev);
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[CineBox Desktop] mpv event listener error:', err);
        }
      }
    });
  };

  window.__CINEBOX_DESKTOP_UPDATER_DISPATCH__ = function (ev) {
    if (!ev || typeof ev !== 'object') return;
    updaterListeners.forEach(function (cb) {
      try {
        cb(ev);
      } catch (_) {}
    });
  };

  async function registerRule(rule) {
    var payload = {
      url: String((rule && rule.url) || ''),
      headers: (rule && rule.headers) || {},
      slot: rule && typeof rule.slot === 'number' ? rule.slot : null,
    };
    try {
      return await tauriInvoke('bridge_register_rule', { rule: payload });
    } catch (_ipcErr) {
      // Fallback directly to local HTTP bridge (still 127.0.0.1, 0 VPS traffic)
      try {
        var resp = await fetch(LOCAL_PROXY_BASE_URL + '/__register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) return { ok: false };
        return await resp.json();
      } catch (_httpErr) {
        return { ok: false };
      }
    }
  }

  var mpvApi = {
    load: function (opts) {
      var payload = {
        url: String((opts && opts.url) || ''),
        headers: (opts && opts.headers) || {},
        startSec:
          opts && typeof opts.startSec === 'number' && isFinite(opts.startSec)
            ? opts.startSec
            : null,
        title: opts && typeof opts.title === 'string' ? opts.title : null,
        subs: Array.isArray(opts && opts.subs) ? opts.subs : [],
      };
      return tauriInvoke('mpv_load', { opts: payload });
    },
    stop: function () {
      setMpvStageActive(false);
      return tauriInvoke('mpv_stop', {});
    },
    play: function () {
      return tauriInvoke('mpv_play', {});
    },
    pause: function () {
      return tauriInvoke('mpv_pause', {});
    },
    seek: function (sec) {
      return tauriInvoke('mpv_seek', { sec: Number(sec) || 0 });
    },
    setVolume: function (vol01) {
      var clamped = Math.max(0, Math.min(1, Number(vol01)));
      return tauriInvoke('mpv_set_volume', { vol01: isFinite(clamped) ? clamped : 1 });
    },
    setMuted: function (muted) {
      return tauriInvoke('mpv_set_muted', { muted: Boolean(muted) });
    },
    setRate: function (rate) {
      var val = Number(rate);
      return tauriInvoke('mpv_set_rate', { rate: isFinite(val) && val > 0 ? val : 1.0 });
    },
    setFitMode: function (mode) {
      var m = mode === 'cover' || mode === 'fill' ? mode : 'contain';
      return tauriInvoke('mpv_set_fit_mode', { mode: m });
    },
    selectAudio: function (id) {
      return tauriInvoke('mpv_select_audio', { id: Number(id) || 0 });
    },
    selectSub: function (id) {
      return tauriInvoke('mpv_select_sub', { id: Number(id) || 0 });
    },
    setBounds: function (rect) {
      var r = {
        x: Number((rect && rect.x) || 0),
        y: Number((rect && rect.y) || 0),
        width: Math.max(0, Number((rect && rect.width) || 0)),
        height: Math.max(0, Number((rect && rect.height) || 0)),
        dpr: Number((rect && rect.dpr) || window.devicePixelRatio || 1),
        visible: Boolean(rect && rect.visible),
      };
      setMpvStageActive(r.visible && r.width > 0 && r.height > 0);
      return tauriInvoke('mpv_set_bounds', { rect: r });
    },
    onEvent: function (cb) {
      if (typeof cb !== 'function') {
        return function () {};
      }
      listeners.add(cb);
      return function () {
        listeners.delete(cb);
      };
    },
  };

  function openServerSettings() {
    setMpvStageActive(false);
    return tauriInvoke('open_server_settings', {});
  }

  function openExternalUrl(url) {
    return tauriInvoke('updater_open_external_url', { url: String(url || '') }).then(function () {
      return true;
    });
  }

  var updaterApi = {
    startDownload: function (opts) {
      var o = opts || {};
      return tauriInvoke('updater_start_download', {
        url: String(o.url || ''),
        fileName: typeof o.fileName === 'string' && o.fileName ? o.fileName : null,
      }).then(function () {
        return true;
      });
    },
    cancelDownload: function () {
      return tauriInvoke('updater_cancel_download', {}).then(function () {
        return true;
      });
    },
    installDownloaded: function () {
      setMpvStageActive(false);
      return tauriInvoke('updater_install_and_restart', {}).then(function () {
        return true;
      });
    },
    onEvent: function (cb) {
      if (typeof cb !== 'function') {
        return function () {};
      }
      updaterListeners.add(cb);
      return function () {
        updaterListeners.delete(cb);
      };
    },
  };

  // Global desktop shortcut: Ctrl+Shift+, or F9 opens built-in server/decoder settings
  window.addEventListener(
    'keydown',
    function (e) {
      if ((e.ctrlKey && e.shiftKey && e.key === ',') || e.key === 'F9') {
        e.preventDefault();
        openServerSettings().catch(function () {});
      }
    },
    true
  );

  // Clean up mpv overlay when navigating away from a remote page
  window.addEventListener('beforeunload', function () {
    setMpvStageActive(false);
    try {
      tauriInvoke('mpv_stop', {}).catch(function () {});
    } catch (_) {}
  });

  Object.defineProperty(window, '__CINEBOX_DESKTOP__', {
    value: Object.freeze({
      version: APP_VERSION,
      platform: 'windows',
      localProxyBaseUrl: LOCAL_PROXY_BASE_URL,
      registerRule: registerRule,
      mpv: Object.freeze(mpvApi),
      updater: Object.freeze(updaterApi),
      openExternalUrl: openExternalUrl,
      openServerSettings: openServerSettings,
    }),
    writable: false,
    configurable: false,
    enumerable: true,
  });
})();
