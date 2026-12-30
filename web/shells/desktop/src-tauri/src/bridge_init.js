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

  var lastHoleRect = null;
  var mpvStageActive = false;
  var miniModeActive = false;

  function ensureTransparentStyle() {
    if (document.getElementById('cinebox-desktop-mpv-style')) return;
    var style = document.createElement('style');
    style.id = 'cinebox-desktop-mpv-style';
    style.textContent =
      'html.cinebox-mpv-active, html.cinebox-mpv-active body, html[data-cinebox-mpv-active="true"], html[data-cinebox-mpv-active="true"] body { background: transparent !important; background-color: transparent !important; }\n' +
      '#cinebox-desktop-opaque-backdrop { position: fixed; inset: 0; z-index: -1; pointer-events: none; background-color: #0b0c10; display: none; }\n' +
      'html.cinebox-mpv-active #cinebox-desktop-opaque-backdrop, html[data-cinebox-mpv-active="true"] #cinebox-desktop-opaque-backdrop { display: block; }\n' +
      'html.cinebox-mpv-active header, html[data-cinebox-mpv-active="true"] header { background-color: #0b0c10 !important; }\n' +
      'html.cinebox-mpv-active :fullscreen, html.cinebox-mpv-active :fullscreen::backdrop, html[data-cinebox-mpv-active="true"] :fullscreen, html[data-cinebox-mpv-active="true"] :fullscreen::backdrop { background: transparent !important; background-color: transparent !important; }';
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureOpaqueBackdrop() {
    var existing = document.getElementById('cinebox-desktop-opaque-backdrop');
    if (existing) return existing;
    if (!document.body) return null;
    var el = document.createElement('div');
    el.id = 'cinebox-desktop-opaque-backdrop';
    el.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(el, document.body.firstChild);
    return el;
  }

  function applyBackdropCutout() {
    var backdrop = ensureOpaqueBackdrop();
    if (!backdrop) return;
    if (mpvStageActive && lastHoleRect) {
      var h = lastHoleRect;
      backdrop.style.clipPath =
        'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ' +
        h.x1 + 'px ' + h.y1 + 'px, ' +
        h.x2 + 'px ' + h.y1 + 'px, ' +
        h.x2 + 'px ' + h.y2 + 'px, ' +
        h.x1 + 'px ' + h.y2 + 'px, ' +
        h.x1 + 'px ' + h.y1 + 'px)';
    } else {
      backdrop.style.clipPath = 'none';
    }
  }

  function setMpvStageActive(active, holeRect) {
    mpvStageActive = Boolean(active);
    lastHoleRect = active && holeRect ? holeRect : null;
    try {
      if (!document.documentElement) return;
      ensureTransparentStyle();
      if (mpvStageActive) {
        document.documentElement.classList.add('cinebox-mpv-active');
      } else {
        document.documentElement.classList.remove('cinebox-mpv-active');
      }
      applyBackdropCutout();
    } catch (_) {}
  }

  if (typeof document !== 'undefined') {
    var onReady = function () {
      try {
        ensureTransparentStyle();
        applyBackdropCutout();
      } catch (_) {}
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', onReady, { once: true });
    } else {
      onReady();
    }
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
    addSub: function (url, title) {
      return tauriInvoke('mpv_add_sub', {
        url: String(url || ''),
        title: typeof title === 'string' && title.trim() ? title.trim() : null,
      });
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
      var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
      var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
      // Inset non-edge sides by 1px inside the stage border so the cutout sits strictly inside
      // the underlying mpv_hwnd (which bleeds +2px outward), eliminating HiDPI sub-pixel slits.
      var rawX1 = Math.ceil(r.x);
      var rawY1 = Math.ceil(r.y);
      var rawX2 = Math.floor(r.x + r.width);
      var rawY2 = Math.floor(r.y + r.height);
      var x1 = Math.max(0, Math.min(vw, rawX1 > 0 ? rawX1 + 1 : rawX1));
      var y1 = Math.max(0, Math.min(vh, rawY1 > 0 ? rawY1 + 1 : rawY1));
      var x2 = Math.max(0, Math.min(vw, rawX2 < vw ? rawX2 - 1 : rawX2));
      var y2 = Math.max(0, Math.min(vh, rawY2 < vh ? rawY2 - 1 : rawY2));
      var hasHole = r.visible && x2 > x1 && y2 > y1;
      setMpvStageActive(hasHole, hasHole ? { x1: x1, y1: y1, x2: x2, y2: y2 } : null);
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

  var miniWindowApi = {
    enter: function (opts) {
      var o = opts || {};
      return tauriInvoke('window_set_mini_mode', {
        opts: {
          enabled: true,
          width: typeof o.width === 'number' && isFinite(o.width) ? o.width : null,
          height: typeof o.height === 'number' && isFinite(o.height) ? o.height : null,
        },
      }).then(function (active) {
        miniModeActive = Boolean(active);
        return miniModeActive;
      });
    },
    exit: function () {
      miniModeActive = false;
      return tauriInvoke('window_set_mini_mode', {
        opts: {
          enabled: false,
          width: null,
          height: null,
        },
      }).then(function (active) {
        miniModeActive = Boolean(active);
        return miniModeActive;
      });
    },
    setAlwaysOnTop: function (alwaysOnTop) {
      return tauriInvoke('window_set_always_on_top', {
        alwaysOnTop: Boolean(alwaysOnTop),
      });
    },
    startDragging: function () {
      return tauriInvoke('window_start_dragging', {});
    },
    startResizeDragging: function (direction) {
      return tauriInvoke('window_start_resize_dragging', {
        direction: String(direction || 'SouthEast'),
      });
    },
  };

  var liveAuthApi = {
    openLogin: function (platform) {
      return tauriInvoke('live_cookie_open', {
        platform: String(platform || ''),
      }).then(function () {
        return true;
      });
    },
    readCookies: function (platform) {
      return tauriInvoke('live_cookie_read', {
        platform: String(platform || ''),
      });
    },
    closeLogin: function () {
      return tauriInvoke('live_cookie_close', {});
    },
  };

  var offlineListeners = new Set();
  window.__CINEBOX_DESKTOP_OFFLINE_DISPATCH__ = function (ev) {
    if (!ev || typeof ev !== 'object') return;
    offlineListeners.forEach(function (cb) {
      try {
        cb(ev);
      } catch (_) {}
    });
  };

  var offlineApi = {
    download: function (req) {
      return tauriInvoke('offline_download', { req: req || {} });
    },
    cancel: function (id) {
      return tauriInvoke('offline_cancel', { id: String(id || '') });
    },
    remove: function (id) {
      return tauriInvoke('offline_remove', { id: String(id || '') });
    },
    get: function (id) {
      return tauriInvoke('offline_get', { id: String(id || '') });
    },
    list: function (kind) {
      return tauriInvoke('offline_list', { kind: kind ? String(kind) : null });
    },
    clearKind: function (kind) {
      return tauriInvoke('offline_clear_kind', { kind: String(kind || '') });
    },
    getUsage: function () {
      return tauriInvoke('offline_get_usage', {});
    },
    setCacheLimit: function (kind, maxBytes) {
      return tauriInvoke('offline_set_cache_limit', {
        kind: String(kind || ''),
        maxBytes: Math.max(0, Math.floor(Number(maxBytes) || 0)),
      });
    },
    onEvent: function (cb) {
      if (typeof cb !== 'function') return function () {};
      offlineListeners.add(cb);
      return function () {
        offlineListeners.delete(cb);
      };
    },
  };

  // Global desktop shortcut: Ctrl+Shift+, / Cmd+Shift+, / Cmd+, / F9 opens built-in server/decoder settings
  window.addEventListener(
    'keydown',
    function (e) {
      var isWinShortcut = e.ctrlKey && e.shiftKey && e.key === ',';
      var isMacShortcut = e.metaKey && !e.ctrlKey && !e.altKey && e.key === ',';
      if (isWinShortcut || isMacShortcut || e.key === 'F9') {
        e.preventDefault();
        openServerSettings().catch(function () {});
      }
    },
    true
  );

  // Clean up mpv overlay & mini-window state when navigating away from a remote page
  window.addEventListener('beforeunload', function () {
    setMpvStageActive(false);
    if (miniModeActive) {
      miniModeActive = false;
      try {
        tauriInvoke('window_set_mini_mode', {
          opts: { enabled: false, width: null, height: null },
        }).catch(function () {});
      } catch (_) {}
    }
    try {
      tauriInvoke('mpv_stop', {}).catch(function () {});
    } catch (_) {}
  });

  Object.defineProperty(window, '__CINEBOX_DESKTOP__', {
    value: Object.freeze({
      version: APP_VERSION,
      platform: '__APP_PLATFORM__',
      arch: '__APP_ARCH__',
      localProxyBaseUrl: LOCAL_PROXY_BASE_URL,
      registerRule: registerRule,
      mpv: Object.freeze(mpvApi),
      miniWindow: Object.freeze(miniWindowApi),
      updater: Object.freeze(updaterApi),
      liveAuth: Object.freeze(liveAuthApi),
      offline: Object.freeze(offlineApi),
      openExternalUrl: openExternalUrl,
      openServerSettings: openServerSettings,
    }),
    writable: false,
    configurable: false,
    enumerable: true,
  });
})();
