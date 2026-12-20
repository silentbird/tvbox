(function () {
  function invoke(cmd, args) {
    const fn =
      (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) ||
      (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);
    if (!fn) return Promise.reject(new Error('Tauri IPC 不可用'));
    return fn(cmd, args || {});
  }

  const isMac =
    (window.__CINEBOX_DESKTOP__ && window.__CINEBOX_DESKTOP__.platform === 'macos') ||
    /Mac/i.test(navigator.platform || navigator.userAgent || '');

  let appConfig = {
    endpoints: [],
    activeEndpointId: null,
    mpv: {
      hwdec: isMac ? 'videotoolbox' : 'd3d11va',
      gpuApi: isMac ? 'auto' : 'd3d11',
      hdrPassthrough: false,
      audioPassthrough: false,
      deband: false,
      shaderPreset: 'none',
      cacheMb: 256,
    },
    network: {
      dohEnabled: true,
      dohProvider: 'alidns',
      ipv4First: true,
    },
  };

  let healthMap = new Map();
  let autoCancelled = false;

  const $ = (id) => document.getElementById(id);

  function showToast(msg, kind) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast' + (kind ? ' ' + kind : '');
  }

  function hideToast() {
    $('toast').classList.add('hidden');
  }

  function renderEndpoints() {
    const list = $('endpoint-list');
    list.innerHTML = '';

    if (!appConfig.endpoints.length) {
      const empty = document.createElement('div');
      empty.className = 'endpoint-empty';
      empty.textContent =
        '尚未配置 CineBox 服务器。请在下方添加你的主服务器地址（可同时添加 IPv6 / Tailscale 备用线路）。';
      list.appendChild(empty);
      return;
    }

    appConfig.endpoints.forEach((ep, idx) => {
      const row = document.createElement('div');
      row.className = 'endpoint-row';

      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = ep.enabled !== false;
      toggle.title = '启用 / 禁用该线路';
      toggle.addEventListener('change', () => {
        appConfig.endpoints[idx].enabled = toggle.checked;
        persistConfig(false);
      });

      const info = document.createElement('div');
      info.className = 'endpoint-info';

      const titleLine = document.createElement('div');
      titleLine.className = 'endpoint-title';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = ep.name || '未命名线路';
      titleLine.appendChild(nameSpan);

      if (ep.preferredIp) {
        const ipBadge = document.createElement('span');
        ipBadge.className = 'badge ip';
        ipBadge.textContent = '优选 ' + ep.preferredIp;
        titleLine.appendChild(ipBadge);
      }

      const health = healthMap.get(ep.id);
      if (health) {
        const stBadge = document.createElement('span');
        if (health.reachable) {
          stBadge.className = 'badge ok';
          stBadge.textContent =
            (health.latencyMs != null ? health.latencyMs + ' ms' : '可用') +
            (health.resolvedIp ? ' · ' + health.resolvedIp : '');
        } else {
          stBadge.className = 'badge err';
          stBadge.textContent = health.error ? '失败: ' + health.error.slice(0, 48) : '不可达';
        }
        titleLine.appendChild(stBadge);
      }

      const urlLine = document.createElement('div');
      urlLine.className = 'endpoint-url';
      urlLine.textContent = ep.url;

      info.appendChild(titleLine);
      info.appendChild(urlLine);

      const actions = document.createElement('div');
      actions.className = 'endpoint-actions';

      const btnConn = document.createElement('button');
      btnConn.className = 'btn btn-primary btn-sm';
      btnConn.textContent = '直连';
      btnConn.addEventListener('click', () => connectSingle(ep));

      const btnProbe = document.createElement('button');
      btnProbe.className = 'btn btn-secondary btn-sm';
      btnProbe.textContent = '测速';
      btnProbe.addEventListener('click', () => probeSingle(ep, btnProbe));

      const btnDel = document.createElement('button');
      btnDel.className = 'btn btn-danger btn-sm';
      btnDel.textContent = '删除';
      btnDel.addEventListener('click', () => {
        appConfig.endpoints.splice(idx, 1);
        healthMap.delete(ep.id);
        renderEndpoints();
        persistConfig(false);
      });

      actions.appendChild(btnConn);
      actions.appendChild(btnProbe);
      actions.appendChild(btnDel);

      row.appendChild(toggle);
      row.appendChild(info);
      row.appendChild(actions);
      list.appendChild(row);
    });
  }

  function applyPlatformUi(platform) {
    const mac = platform === 'macos';
    const hwdecSelect = $('mpv-hwdec');
    if (hwdecSelect) {
      hwdecSelect.innerHTML = mac
        ? '<option value="videotoolbox">videotoolbox（推荐 · Apple Silicon / Intel 硬解）</option>' +
          '<option value="auto-safe">auto-safe（自动兼容回退）</option>' +
          '<option value="no">no（纯 CPU 软解）</option>'
        : '<option value="d3d11va">d3d11va（推荐 · 零拷贝硬解）</option>' +
          '<option value="auto-safe">auto-safe（自动兼容回退）</option>' +
          '<option value="no">no（纯 CPU 软解）</option>';
    }
    const gpuField = $('field-gpu-api');
    if (gpuField) {
      gpuField.style.display = mac ? 'none' : '';
    }
    const hdrTitle = $('hdr-toggle-title');
    if (hdrTitle) {
      hdrTitle.textContent = mac
        ? 'macOS EDR / HDR 直通 (target-colorspace-hint)'
        : 'Windows HDR 真直通 (target-colorspace-hint)';
    }
    const audioTitle = $('audio-toggle-title');
    if (audioTitle) {
      audioTitle.textContent = mac
        ? '音频源码直通 (CoreAudio / HDMI SPDIF)'
        : '音频源码直通 (WASAPI / HDMI SPDIF)';
    }
    const shortcutEl = $('diag-shortcut');
    if (shortcutEl) {
      shortcutEl.innerHTML = mac
        ? '<kbd>⌘</kbd> + <kbd>,</kbd> 或 <kbd>F9</kbd>'
        : '<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>,</kbd> 或 <kbd>F9</kbd>';
    }
  }

  function renderSettings() {
    const defaultHwdec = isMac ? 'videotoolbox' : 'd3d11va';
    const defaultGpu = isMac ? 'auto' : 'd3d11';
    $('mpv-hwdec').value = appConfig.mpv.hwdec || defaultHwdec;
    if (!$('mpv-hwdec').value) $('mpv-hwdec').value = defaultHwdec;
    $('mpv-gpu-api').value = appConfig.mpv.gpuApi || defaultGpu;
    if (!$('mpv-gpu-api').value) $('mpv-gpu-api').value = defaultGpu;
    $('mpv-shader').value = appConfig.mpv.shaderPreset || 'none';
    $('mpv-cache').value = String(appConfig.mpv.cacheMb || 256);
    $('mpv-hdr').checked = Boolean(appConfig.mpv.hdrPassthrough);
    $('mpv-audio-spdif').checked = Boolean(appConfig.mpv.audioPassthrough);
    $('mpv-deband').checked = Boolean(appConfig.mpv.deband);

    $('net-doh').checked = appConfig.network.dohEnabled !== false;
    $('net-ipv4').checked = appConfig.network.ipv4First !== false;
    $('net-doh-provider').value = appConfig.network.dohProvider || 'alidns';
  }

  function collectSettingsFromForm() {
    appConfig.mpv = {
      hwdec: $('mpv-hwdec').value,
      gpuApi: $('mpv-gpu-api').value,
      shaderPreset: $('mpv-shader').value,
      cacheMb: Number($('mpv-cache').value) || 256,
      hdrPassthrough: $('mpv-hdr').checked,
      audioPassthrough: $('mpv-audio-spdif').checked,
      deband: $('mpv-deband').checked,
    };
    appConfig.network = {
      dohEnabled: $('net-doh').checked,
      ipv4First: $('net-ipv4').checked,
      dohProvider: $('net-doh-provider').value,
    };
  }

  async function persistConfig(notify) {
    collectSettingsFromForm();
    try {
      appConfig = await invoke('save_app_config', { config: appConfig });
      renderEndpoints();
      if (notify) {
        showToast('配置已保存并应用到 libmpv 引擎', 'ok');
      }
      return true;
    } catch (err) {
      showToast('保存配置失败：' + String(err), 'error');
      return false;
    }
  }

  async function probeSingle(ep, btn) {
    btn.disabled = true;
    btn.textContent = '测速中…';
    try {
      const res = await invoke('probe_single_server', { endpoint: ep });
      healthMap.set(ep.id, res);
      renderEndpoints();
    } catch (err) {
      showToast('测速失败：' + String(err), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '测速';
    }
  }

  async function probeAll() {
    if (!appConfig.endpoints.length) {
      showToast('请先添加至少一个服务器线路', 'error');
      return [];
    }
    $('btn-probe-all').disabled = true;
    $('btn-probe-all').textContent = '测速中…';
    try {
      await persistConfig(false);
      const results = await invoke('probe_servers');
      results.forEach((r) => healthMap.set(r.endpointId, r));
      renderEndpoints();
      const okCount = results.filter((r) => r.reachable).length;
      showToast(`测速完成：${okCount}/${results.length} 条线路可用`, okCount > 0 ? 'ok' : 'error');
      return results;
    } catch (err) {
      showToast('并发测速异常：' + String(err), 'error');
      return [];
    } finally {
      $('btn-probe-all').disabled = false;
      $('btn-probe-all').textContent = '并发测速';
    }
  }

  async function connectSingle(ep) {
    hideToast();
    await persistConfig(false);
    try {
      await invoke('navigate_to_server', { url: ep.url, endpointId: ep.id });
    } catch (err) {
      showToast('连接失败：' + String(err), 'error');
    }
  }

  async function connectBest(isAuto) {
    if (!appConfig.endpoints.some((e) => e.enabled !== false)) {
      if (!isAuto) showToast('请先添加并启用至少一条服务器线路', 'error');
      return;
    }
    if (isAuto) {
      $('connecting-banner').classList.remove('hidden');
    }
    $('btn-connect-best').disabled = true;
    try {
      const results = await invoke('probe_servers');
      results.forEach((r) => healthMap.set(r.endpointId, r));
      renderEndpoints();

      if (isAuto && autoCancelled) {
        $('connecting-banner').classList.add('hidden');
        return;
      }

      const reachable = results
        .filter((r) => r.reachable)
        .sort((a, b) => (a.latencyMs ?? 999999) - (b.latencyMs ?? 999999));

      if (!reachable.length) {
        $('connecting-banner').classList.add('hidden');
        showToast('所有已启用线路均不可达，请检查网络、开启 DoH 或添加备用线路', 'error');
        return;
      }

      const best = reachable[0];
      $('connecting-title').textContent = `已选中最快线路：${best.name} (${best.latencyMs ?? 0} ms)`;
      await invoke('navigate_to_server', { url: best.url, endpointId: best.endpointId });
    } catch (err) {
      $('connecting-banner').classList.add('hidden');
      showToast('自动连接失败：' + String(err), 'error');
    } finally {
      $('btn-connect-best').disabled = false;
    }
  }

  async function loadDiagnostics() {
    try {
      const diag = await invoke('get_diagnostics');
      $('diag-bridge').textContent = diag.localProxyBaseUrl + '（运行中 · 0 VPS 流量）';
      $('diag-cfg').textContent = diag.configPath;
      if (diag.mpv && diag.mpv.available) {
        $('diag-mpv').textContent =
          '已就绪 (API ' + (diag.mpv.apiVersion || '2.x') + ') · ' + (diag.mpv.libraryPath || '');
        $('diag-mpv').style.color = '#86efac';
      } else {
        $('diag-mpv').textContent =
          (diag.mpv && diag.mpv.error) ||
          (isMac ? '未检测到 libmpv.2.dylib（仅回退模式）' : '未检测到 libmpv-2.dll（仅回退模式）');
        $('diag-mpv').style.color = '#fca5a5';
      }
    } catch (err) {
      $('diag-mpv').textContent = '诊断不可用：' + String(err);
    }
  }

  $('add-endpoint-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('ep-name').value.trim();
    const url = $('ep-url').value.trim();
    const preferredIp = $('ep-ip').value.trim();
    if (!url) return;

    const ep = {
      id: 'ep_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: name || url,
      url,
      preferredIp: preferredIp || null,
      enabled: true,
    };
    appConfig.endpoints.push(ep);
    const saved = await persistConfig(false);
    if (saved) {
      $('ep-name').value = '';
      $('ep-url').value = '';
      $('ep-ip').value = '';
      showToast('已添加服务器线路，可点击「测速」或「连接最快线路」', 'ok');
    } else {
      appConfig.endpoints.pop();
      renderEndpoints();
    }
  });

  $('btn-probe-all').addEventListener('click', probeAll);
  $('btn-connect-best').addEventListener('click', async () => {
    autoCancelled = false;
    await persistConfig(false);
    await connectBest(false);
  });
  $('btn-save').addEventListener('click', () => persistConfig(true));
  $('btn-cancel-auto').addEventListener('click', () => {
    autoCancelled = true;
    $('connecting-banner').classList.add('hidden');
  });

  async function init() {
    applyPlatformUi(isMac ? 'macos' : 'windows');
    try {
      appConfig = await invoke('get_app_config');
    } catch (err) {
      showToast('读取配置失败：' + String(err), 'error');
    }
    renderEndpoints();
    renderSettings();
    loadDiagnostics();

    const isExplicitSettings = window.location.hash === '#settings';
    if (!isExplicitSettings && appConfig.endpoints.some((e) => e.enabled !== false)) {
      connectBest(true);
    }
  }

  init();
})();
