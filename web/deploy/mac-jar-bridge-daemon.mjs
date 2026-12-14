#!/usr/bin/env node
/**
 * Mac 宿主机 Android 无头模拟器轻量守护进程（零外部依赖，常驻约 15~20 MB 内存）
 *
 * 供 OrbStack / Docker 中的 tvbox-web 容器通过 http://host.docker.internal:19979 调用：
 * - GET  /status          实时状态（未运行/启动中/运行中、AVD/SDK/APK 就绪、空闲倒计时、已加载 JAR 数）
 * - POST /settings        更新 AVD 名、内存上限、空闲自动关机分钟数、自动唤醒开关
 * - POST /start           无头拉起 ARM64 模拟器 -> 安装 APK -> 拉起 SpiderBridgeService -> adb forward
 * - POST /stop            关闭模拟器释放全部内存
 * - GET  /bridge/health   转发至模拟器 /bridge/health
 * - POST /bridge/spider   按需自动唤醒模拟器并转发爬虫调用
 * - GET  /proxy*          透明转发模拟器内 Spider 返回的本地 /proxy 流
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LISTEN_HOST = process.env.DAEMON_HOST || '0.0.0.0';
const LISTEN_PORT = Number(process.env.DAEMON_PORT || 19979);
const ANDROID_PACKAGE = 'com.github.tvbox.osc.jun';
const BRIDGE_SERVICE = `${ANDROID_PACKAGE}/com.github.tvbox.osc.server.SpiderBridgeService`;
const EMULATOR_CONSOLE_PORT = 5560;
const EMULATOR_SERIAL = `emulator-${EMULATOR_CONSOLE_PORT}`;
const LOCAL_FORWARD_PORT = Number(process.env.JAR_BRIDGE_PORT || 19978);
const DEVICE_SERVER_PORT = 9978;
const DEFAULT_RELEASE_APK_URL =
  process.env.JAR_BRIDGE_APK_URL ||
  'https://github.com/silentbird/tvbox/releases/download/bridge-apk-v1/TVBox_debug-java64.apk';

const DATA_DIR = path.resolve(__dirname, '../data');

const settings = {
  avdName: process.env.JAR_BRIDGE_AVD || 'tvbox_bridge',
  memoryMb: Number(process.env.JAR_BRIDGE_MEMORY_MB || 1024),
  idleShutdownMinutes: Number(process.env.JAR_BRIDGE_IDLE_MINUTES || 20),
  autoStart: true,
};

let state = 'stopped'; // 'stopped' | 'starting' | 'running' | 'error'
let child = null;
let activeSerial = null;
let startedAt = null;
let lastUsedAt = null;
let lastError = null;
let lastHealth = null;
let startPromise = null;
const forwardedEmuPorts = new Map();

function xmlEscape(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readCatNodePanCookies() {
  const cfgPath = path.join(DATA_DIR, 'catnode', 'wexfnwconfig.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const pan = raw?.pan ?? {};
    const quark = typeof pan.quark?.cookie === 'string' ? pan.quark.cookie.trim() : '';
    const baidu = typeof pan.baidu?.cookie === 'string' ? pan.baidu.cookie.trim() : '';
    const ucCookie = typeof pan.uc?.cookie === 'string' ? pan.uc.cookie.trim() : '';
    const ucToken = typeof pan.uc?.token === 'string' ? pan.uc.token.trim() : '';
    const pan115 = typeof pan.pan115?.cookie === 'string' ? pan.pan115.cookie.trim() : '';
    const pan189 = typeof pan.pan189?.cookie === 'string' ? pan.pan189.cookie.trim() : '';
    if (!quark && !baidu && !ucCookie && !ucToken && !pan115 && !pan189) return null;
    return { quark, baidu, ucCookie, ucToken, pan115, pan189 };
  } catch {
    return null;
  }
}

async function pushCookiesToWexProxy(cookies) {
  if (!cookies) return 0;
  const pairs = [
    ['setQuarkCookie', cookies.quark],
    ['setBaiduCookie', cookies.baidu],
    ['setUcCookie', cookies.ucCookie],
    ['setUcToken', cookies.ucToken],
    ['setPan115Cookie', cookies.pan115],
    ['setPan189Cookie', cookies.pan189],
  ];
  let okCount = 0;
  for (const [action, val] of pairs) {
    if (!val) continue;
    try {
      const res = await fetch(
        `http://127.0.0.1:${LOCAL_FORWARD_PORT}/proxy?do=pan&action=${action}&value=${encodeURIComponent(val)}`,
        { signal: AbortSignal.timeout(5_000) },
      );
      if (res.ok) okCount += 1;
    } catch {
      // ignore if bridge or Wex PanConfig is not running yet
    }
  }
  return okCount;
}

async function syncCatNodePanCookies(adbBin, serial) {
  const cookies = readCatNodePanCookies();
  if (!cookies) return { synced: false, providers: [] };

  const providers = [];
  if (cookies.quark) providers.push('quark');
  if (cookies.baidu) providers.push('baidu');
  if (cookies.ucCookie || cookies.ucToken) providers.push('uc');
  if (cookies.pan115) providers.push('pan115');
  if (cookies.pan189) providers.push('pan189');

  // Android 11+ 授予外置存储管理权限，确保 JAR 爬虫可读取 /sdcard/TVBox 与 /sdcard/tvfan
  await runAdb(
    adbBin,
    ['-s', serial, 'shell', 'appops', 'set', ANDROID_PACKAGE, 'MANAGE_EXTERNAL_STORAGE', 'allow'],
    5_000,
  ).catch(() => {});

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvbox-pan-sync-'));
  try {
    const pushText = async (remotePath, content) => {
      if (!content) return;
      const localFile = path.join(tmpDir, `${crypto.randomBytes(4).toString('hex')}.txt`);
      fs.writeFileSync(localFile, content, 'utf8');
      const remoteDir = path.posix.dirname(remotePath);
      await runAdb(adbBin, ['-s', serial, 'shell', `mkdir -p "${remoteDir}"`], 5_000).catch(() => {});
      await runAdb(adbBin, ['-s', serial, 'push', localFile, remotePath], 10_000).catch(() => {});
    };

    const kvLines = [];
    if (cookies.quark) kvLines.push(`quark=${cookies.quark}`);
    if (cookies.ucCookie) kvLines.push(`uc=${cookies.ucCookie}`);
    if (cookies.baidu) kvLines.push(`baidu=${cookies.baidu}`);
    if (kvLines.length > 0) {
      const cloudDriveText = `${kvLines.join('\n')}\n`;
      await pushText('/sdcard/tvfan/Cloud-drive.txt', cloudDriveText);
      await pushText('/sdcard/TV/tvfan/Cloud-drive.txt', cloudDriveText);
      await pushText('/sdcard/TVBox/tvfan/Cloud-drive.txt', cloudDriveText);
    }

    await pushText('/sdcard/TVBox/quark_cookie.txt', cookies.quark);
    await pushText('/sdcard/TV/quark_cookie.txt', cookies.quark);
    await pushText('/sdcard/TVBox/baidu.txt', cookies.baidu);
    await pushText('/sdcard/TV/baidu_cookie.txt', cookies.baidu);
    await pushText('/sdcard/TVBox/uc_cookie.txt', cookies.ucCookie);
    await pushText('/sdcard/TV/uc_cookie.txt', cookies.ucCookie);
    await pushText('/sdcard/TVBox/uc_token.txt', cookies.ucToken);
    await pushText('/sdcard/TV/uc_token.txt', cookies.ucToken);

    // 同步至 spUtils.xml（饭太硬系 JAR 爬虫读取 quark_ck 等配置）
    try {
      let xml = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n</map>\n";
      try {
        const existing = await runAdb(
          adbBin,
          ['-s', serial, 'shell', `run-as ${ANDROID_PACKAGE} cat shared_prefs/spUtils.xml`],
          5_000,
        );
        if (existing.includes('<map')) xml = existing;
      } catch {
        await runAdb(
          adbBin,
          ['-s', serial, 'shell', `run-as ${ANDROID_PACKAGE} mkdir -p shared_prefs`],
          5_000,
        ).catch(() => {});
      }
      const updates = {
        quark_ck: cookies.quark,
        quark_cookie: cookies.quark,
        uc_ck: cookies.ucCookie,
        uc_cookie: cookies.ucCookie,
        baidu_ck: cookies.baidu,
        baidu_cookie: cookies.baidu,
        bd_ck: cookies.baidu,
        bd_cookie: cookies.baidu,
        dudu_ck: cookies.baidu,
      };
      for (const [k, v] of Object.entries(updates)) {
        if (!v) continue;
        const escaped = xmlEscape(v);
        const re = new RegExp(`<string name="${k}">[\\s\\S]*?</string>`);
        if (re.test(xml)) {
          xml = xml.replace(re, `<string name="${k}">${escaped}</string>`);
        } else {
          xml = xml.replace('</map>', `    <string name="${k}">${escaped}</string>\n</map>`);
        }
      }
      const b64 = Buffer.from(xml, 'utf8').toString('base64');
      await runAdb(
        adbBin,
        [
          '-s',
          serial,
          'shell',
          `run-as ${ANDROID_PACKAGE} sh -c "echo ${b64} | base64 -d > shared_prefs/spUtils.xml"`,
        ],
        8_000,
      );
    } catch {
      // ignore if app data dir not yet created
    }

    // 热推送到运行中的 Wex 内置配置中心接口（立即生效，无需重启模拟器）
    const wexSynced = await pushCookiesToWexProxy(cookies);

    console.log(
      `[mac-jar-daemon] 已同步 CatNode 网盘 Cookie 到模拟器 (${providers.join(', ')}, wexApi=${wexSynced})`,
    );
    return { synced: true, providers };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function ensureEmuPortForward(emuPort) {
  if (!Number.isInteger(emuPort) || emuPort < 1024 || emuPort > 65535) {
    throw new Error(`Invalid emulator port: ${emuPort}`);
  }
  if (emuPort === DEVICE_SERVER_PORT) return LOCAL_FORWARD_PORT;
  const cached = forwardedEmuPorts.get(emuPort);
  if (cached) return cached;
  const adbBin = resolveAdbBin();
  const serial = activeSerial || (adbBin ? await findBootedEmulatorSerial(adbBin) : null);
  if (!adbBin || !serial) {
    throw new Error('无头模拟器未就绪，无法建立端口转发');
  }
  const localPort = 20000 + (emuPort % 10000);
  await runAdb(adbBin, ['-s', serial, 'forward', `tcp:${localPort}`, `tcp:${emuPort}`], 8_000);
  forwardedEmuPorts.set(emuPort, localPort);
  return localPort;
}

function guessContentTypeFromPath(reqPath, rawType) {
  const lowerType = String(rawType || '').toLowerCase();
  if (lowerType && !lowerType.includes('oct-stream') && !lowerType.includes('octet-stream')) {
    return rawType;
  }
  let cleanPath = reqPath.split('?')[0];
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    // ignore
  }
  cleanPath = cleanPath.toLowerCase();
  if (cleanPath.endsWith('.mp4') || cleanPath.endsWith('.m4v')) return 'video/mp4';
  if (cleanPath.endsWith('.mkv')) return 'video/x-matroska';
  if (cleanPath.endsWith('.webm')) return 'video/webm';
  if (cleanPath.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (cleanPath.endsWith('.ts')) return 'video/mp2t';
  return 'application/octet-stream';
}

function streamProxyToLocalPort(localPort, targetPath, req, res) {
  const reqHeaders = {};
  for (const key of ['range', 'accept', 'user-agent', 'referer', 'cookie']) {
    if (req.headers[key]) reqHeaders[key] = req.headers[key];
  }
  const upstreamReq = http.request(
    {
      hostname: '127.0.0.1',
      port: localPort,
      path: targetPath,
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: reqHeaders,
      insecureHTTPParser: true,
    },
    upstreamRes => {
      const outHeaders = {};
      const hasTransferEncoding = Boolean(upstreamRes.headers['transfer-encoding']);
      for (const [k, v] of Object.entries(upstreamRes.headers)) {
        if (v === undefined) continue;
        const lk = k.toLowerCase();
        if (lk === 'transfer-encoding' || lk === 'connection') continue;
        // GoProxy 有时同时输出 Content-Length 与 Transfer-Encoding: chunked，按规范仅保留实际分片长度或去掉冲突的 Content-Length
        if (lk === 'content-length' && hasTransferEncoding) {
          const cr = upstreamRes.headers['content-range'];
          const m = typeof cr === 'string' ? cr.match(/bytes\s+(\d+)-(\d+)\//i) : null;
          if (m) {
            outHeaders['content-length'] = String(Number(m[2]) - Number(m[1]) + 1);
          }
          continue;
        }
        outHeaders[k] = v;
      }
      outHeaders['content-type'] = guessContentTypeFromPath(
        targetPath,
        outHeaders['content-type'] || upstreamRes.headers['content-type'],
      );
      let statusCode = upstreamRes.statusCode || 200;
      if (statusCode === 200 && req.headers.range && upstreamRes.headers['content-range']) {
        statusCode = 206;
      }
      res.writeHead(statusCode, outHeaders);
      if (req.method === 'HEAD') {
        upstreamRes.resume();
        res.end();
        return;
      }
      upstreamRes.pipe(res);
    },
  );
  upstreamReq.on('error', err => {
    if (!res.headersSent) {
      sendJson(res, 502, { ok: false, error: `模拟器流代理连接失败: ${err.message}` });
    } else {
      res.destroy();
    }
  });
  req.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy();
  });
  upstreamReq.end();
}

function resolveSdkRoot() {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT) return process.env.ANDROID_SDK_ROOT;
  const candidates = [
    path.join(os.homedir(), 'Library/Android/sdk'),
    path.join(os.homedir(), 'Android/Sdk'),
    '/opt/android-sdk',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function resolveEmulatorBin() {
  const c = path.join(resolveSdkRoot(), 'emulator', 'emulator');
  return fs.existsSync(c) ? c : null;
}

function resolveAdbBin() {
  const candidates = [
    path.join(resolveSdkRoot(), 'platform-tools', 'adb'),
    '/usr/local/bin/adb',
    '/opt/homebrew/bin/adb',
    '/usr/bin/adb',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveAvdDir(avdName) {
  const avdRoot = path.join(os.homedir(), '.android', 'avd');
  const iniPath = path.join(avdRoot, `${avdName}.ini`);
  if (fs.existsSync(iniPath)) {
    try {
      const text = fs.readFileSync(iniPath, 'utf8');
      const m = text.match(/^\s*path\s*=\s*(.+)\s*$/m);
      if (m && m[1]) return m[1].trim();
    } catch {
      // ignore
    }
  }
  return path.join(avdRoot, `${avdName}.avd`);
}

function checkAvdExists(avdName) {
  return fs.existsSync(path.join(os.homedir(), '.android', 'avd', `${avdName}.ini`));
}

async function isAvdEmulatorRunning(avdName) {
  try {
    const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'pid=,command='], { timeout: 5_000 });
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.includes(avdName)) continue;
      if (line.includes('qemu-system') || line.includes('/emulator/')) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

async function cleanupStaleAvdLocks(avdName) {
  const avdDir = resolveAvdDir(avdName);
  if (!fs.existsSync(avdDir)) return;
  if (await isAvdEmulatorRunning(avdName)) return;

  let entries = [];
  try {
    entries = fs.readdirSync(avdDir);
  } catch {
    return;
  }

  const removed = [];
  for (const name of entries) {
    if (!name.endsWith('.lock')) continue;
    const fullPath = path.join(avdDir, name);
    try {
      fs.rmSync(fullPath, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // ignore
    }
  }
  if (removed.length > 0) {
    console.log(`[mac-jar-daemon] 已清理残留 AVD 锁文件 (${avdName}): ${removed.join(', ')}`);
  }
}

function resolveBridgeApkPath() {
  const candidates = [
    process.env.JAR_BRIDGE_APK,
    path.resolve(__dirname, '../../android/app/build/outputs/apk/java64/debug/TVBox_debug-java64.apk'),
    path.resolve(DATA_DIR, 'TVBox_debug-java64.apk'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).size > 1024 * 1024) return p;
  }
  return null;
}

async function ensureBridgeApkPath() {
  const existing = resolveBridgeApkPath();
  if (existing) return existing;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const targetPath = path.resolve(DATA_DIR, 'TVBox_debug-java64.apk');
  const urls = [DEFAULT_RELEASE_APK_URL];
  if (DEFAULT_RELEASE_APK_URL.startsWith('https://github.com/')) {
    urls.push(`https://gh-proxy.com/${DEFAULT_RELEASE_APK_URL}`);
  }

  let lastErr = '';
  for (const url of urls) {
    const tmp = `${targetPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      console.log(`[mac-jar-daemon] 正在自动下载 SpiderBridge APK: ${url}`);
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1024 * 1024 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
        lastErr = `无效 APK (${buf.length}B)`;
        continue;
      }
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, targetPath);
      return targetPath;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
  }
  throw new Error(`自动下载 APK 失败: ${lastErr}`);
}

async function runAdb(adbBin, args, timeoutMs = 20_000) {
  const { stdout } = await execFileAsync(adbBin, args, { timeout: timeoutMs });
  return stdout.trim();
}

async function findBootedEmulatorSerial(adbBin) {
  try {
    const out = await runAdb(adbBin, ['devices'], 8_000);
    const lines = out.split(/\r?\n/).slice(1);
    for (const line of lines) {
      const [serial, st] = line.trim().split(/\s+/);
      if (serial === EMULATOR_SERIAL && st === 'device') return serial;
    }
    for (const line of lines) {
      const [serial, st] = line.trim().split(/\s+/);
      if (serial?.startsWith('emulator-') && st === 'device') return serial;
    }
  } catch {
    // ignore
  }
  return null;
}

async function probeHealth(timeoutMs = 2000) {
  try {
    const res = await fetch(`http://127.0.0.1:${LOCAL_FORWARD_PORT}/bridge/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

async function getStatus(refresh = true) {
  if (refresh && state !== 'starting') {
    const health = await probeHealth(1500);
    if (health) {
      lastHealth = health;
      state = 'running';
      if (!startedAt) startedAt = Date.now();
      lastError = null;
    } else if (state === 'running' && (!child || child.killed)) {
      state = 'stopped';
      startedAt = null;
      lastHealth = null;
    }
  }

  let idleRemainingSec = null;
  if (state === 'running' && settings.idleShutdownMinutes > 0) {
    const last = lastUsedAt ?? startedAt ?? Date.now();
    const remain = Math.max(0, settings.idleShutdownMinutes * 60_000 - (Date.now() - last));
    idleRemainingSec = Math.ceil(remain / 1000);
  }

  return {
    state,
    avdName: settings.avdName,
    avdExists: checkAvdExists(settings.avdName),
    emulatorAvailable: Boolean(resolveEmulatorBin() && resolveAdbBin()),
    apkBuilt: Boolean(resolveBridgeApkPath()),
    pid: child?.pid ?? null,
    memoryMb: settings.memoryMb,
    idleShutdownMinutes: settings.idleShutdownMinutes,
    autoStart: settings.autoStart,
    startedAt,
    lastUsedAt,
    idleRemainingSec,
    loadedJars: lastHealth?.loadedJars ?? 0,
    loadedSpiders: lastHealth?.loadedSpiders ?? 0,
    androidVersion: lastHealth?.androidVersion,
    abi: lastHealth?.abi,
    lastError,
  };
}

async function startEmulator() {
  if (startPromise) return startPromise;
  startPromise = doStartEmulator().finally(() => {
    startPromise = null;
  });
  return startPromise;
}

async function doStartEmulator() {
  const existing = await probeHealth(1500);
  if (existing) {
    state = 'running';
    lastHealth = existing;
    startedAt = startedAt ?? Date.now();
    lastUsedAt = Date.now();
    lastError = null;
    return getStatus(false);
  }

  const emulatorBin = resolveEmulatorBin();
  const adbBin = resolveAdbBin();
  if (!emulatorBin || !adbBin) {
    state = 'error';
    lastError = 'Mac 宿主机未找到 Android SDK emulator 或 adb';
    throw new Error(lastError);
  }
  if (!checkAvdExists(settings.avdName)) {
    state = 'error';
    lastError = `未找到 AVD "${settings.avdName}"`;
    throw new Error(lastError);
  }

  state = 'starting';
  lastError = null;

  try {
    let serial = await findBootedEmulatorSerial(adbBin);
    let procExited = false;
    let exitedDetail = '';
    const emuLogs = [];
    const appendEmuLog = chunk => {
      const lines = String(chunk)
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
      for (const line of lines) {
        emuLogs.push(line);
        if (emuLogs.length > 30) emuLogs.shift();
        if (/\b(ERROR|FATAL)\b/i.test(line)) {
          console.warn(`[mac-jar-daemon][emu] ${line}`);
        }
      }
    };

    if (!serial) {
      await cleanupStaleAvdLocks(settings.avdName);
      const sdkRoot = resolveSdkRoot();
      const args = [
        '-avd',
        settings.avdName,
        '-port',
        String(EMULATOR_CONSOLE_PORT),
        '-no-window',
        '-no-audio',
        '-no-boot-anim',
        '-no-metrics',
        '-gpu',
        'swiftshader_indirect',
        '-memory',
        String(settings.memoryMb),
      ];
      const proc = spawn(emulatorBin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ANDROID_HOME: sdkRoot, ANDROID_SDK_ROOT: sdkRoot },
      });
      proc.stdout?.on('data', appendEmuLog);
      proc.stderr?.on('data', appendEmuLog);
      child = proc;
      proc.on('error', err => {
        procExited = true;
        exitedDetail = err instanceof Error ? err.message : String(err);
      });
      proc.on('exit', (code, signal) => {
        console.log(`[mac-jar-daemon] 无头模拟器已退出 (code=${code}${signal ? `, signal=${signal}` : ''})`);
        procExited = true;
        exitedDetail = `code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}`;
        if (child === proc) {
          child = null;
          activeSerial = null;
          if (state !== 'starting') {
            state = 'stopped';
            startedAt = null;
            lastHealth = null;
          }
        }
      });
      serial = EMULATOR_SERIAL;
    }

    activeSerial = serial;

    const deadline = Date.now() + 150_000;
    let booted = false;
    while (Date.now() < deadline) {
      if (procExited) {
        const tail = emuLogs.slice(-3).join(' | ');
        throw new Error(`无头模拟器启动后异常退出 (${exitedDetail})${tail ? `: ${tail}` : ''}`);
      }
      try {
        const prop = await runAdb(adbBin, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], 5_000);
        if (prop.trim() === '1') {
          booted = true;
          break;
        }
      } catch {
        // booting
      }
      await new Promise(r => setTimeout(r, 2000));
    }
    if (!booted) throw new Error('无头模拟器启动超时 (>150s)');

    let installed = false;
    try {
      const pm = await runAdb(adbBin, ['-s', serial, 'shell', 'pm', 'path', ANDROID_PACKAGE], 8_000);
      installed = pm.includes('package:');
    } catch {
      installed = false;
    }
    if (!installed) {
      const apk = await ensureBridgeApkPath();
      console.log(`[mac-jar-daemon] 正在安装 APK: ${apk}`);
      await runAdb(adbBin, ['-s', serial, 'install', '-r', '-g', apk], 90_000);
    }

    await syncCatNodePanCookies(adbBin, serial).catch(() => {});

    try {
      await runAdb(adbBin, ['-s', serial, 'shell', 'am', 'start-foreground-service', '-n', BRIDGE_SERVICE], 10_000);
    } catch {
      await runAdb(adbBin, ['-s', serial, 'shell', 'am', 'startservice', '-n', BRIDGE_SERVICE], 10_000);
    }

    await runAdb(
      adbBin,
      ['-s', serial, 'forward', `tcp:${LOCAL_FORWARD_PORT}`, `tcp:${DEVICE_SERVER_PORT}`],
      10_000,
    );

    let health = null;
    for (let i = 0; i < 20; i++) {
      health = await probeHealth(2000);
      if (health) break;
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!health) throw new Error('SpiderBridgeService 已启动但 /bridge/health 无响应');

    // 服务就绪后再补一次 Wex 配置中心 HTTP 热同步
    await pushCookiesToWexProxy(readCatNodePanCookies()).catch(() => {});

    state = 'running';
    lastHealth = health;
    startedAt = Date.now();
    lastUsedAt = Date.now();
    lastError = null;
    console.log(`[mac-jar-daemon] 无头模拟器已就绪 (Android ${health.androidVersion}, ${health.abi})`);
    return getStatus(false);
  } catch (err) {
    state = 'error';
    lastError = err instanceof Error ? err.message : String(err);
    throw err;
  }
}

async function waitForChildExit(proc, timeoutMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return true;
  return new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener('exit', onExit);
      resolve(ok);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    proc.once('exit', onExit);
  });
}

async function stopEmulator() {
  const adbBin = resolveAdbBin();
  const proc = child;
  const serial = activeSerial || (adbBin ? await findBootedEmulatorSerial(adbBin) : null);
  if (adbBin && serial) {
    try {
      await runAdb(adbBin, ['-s', serial, 'forward', '--remove', `tcp:${LOCAL_FORWARD_PORT}`], 5_000);
    } catch {
      // ignore
    }
    try {
      await runAdb(adbBin, ['-s', serial, 'emu', 'kill'], 8_000);
    } catch {
      // ignore
    }
  }
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    // 等待模拟器自然完成快照保存并释放锁文件，避免立刻 SIGTERM 留下残留 .lock
    const exitedCleanly = await waitForChildExit(proc, 12_000);
    if (!exitedCleanly && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      await waitForChildExit(proc, 4_000);
    }
  }
  child = null;
  activeSerial = null;
  forwardedEmuPorts.clear();
  state = 'stopped';
  startedAt = null;
  lastUsedAt = null;
  lastHealth = null;
  lastError = null;
  return getStatus(false);
}

// 空闲自动关机巡检
setInterval(() => {
  if (state !== 'running' || settings.idleShutdownMinutes <= 0) return;
  const last = lastUsedAt ?? startedAt;
  if (!last) return;
  if (Date.now() - last >= settings.idleShutdownMinutes * 60_000) {
    console.log(`[mac-jar-daemon] 已空闲 ${settings.idleShutdownMinutes} 分钟，自动关闭无头模拟器释放内存`);
    void stopEmulator().catch(() => {});
  }
}, 30_000).unref();

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += String(chunk);
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${LISTEN_PORT}`);
  const pathname = urlObj.pathname;

  try {
    if (req.method === 'GET' && pathname === '/status') {
      sendJson(res, 200, await getStatus(true));
      return;
    }

    if (req.method === 'POST' && pathname === '/settings') {
      const body = await readJsonBody(req);
      if (typeof body.avdName === 'string' && body.avdName.trim()) {
        settings.avdName = body.avdName.trim().slice(0, 64);
      }
      if (Number.isFinite(Number(body.memoryMb))) {
        settings.memoryMb = Math.min(4096, Math.max(768, Math.round(Number(body.memoryMb))));
      }
      if (Number.isFinite(Number(body.idleShutdownMinutes))) {
        settings.idleShutdownMinutes = Math.min(240, Math.max(0, Math.round(Number(body.idleShutdownMinutes))));
      }
      if (typeof body.autoStart === 'boolean') {
        settings.autoStart = body.autoStart;
      }
      sendJson(res, 200, await getStatus(false));
      return;
    }

    if (req.method === 'POST' && pathname === '/start') {
      sendJson(res, 200, await startEmulator());
      return;
    }

    if (req.method === 'POST' && pathname === '/stop') {
      sendJson(res, 200, await stopEmulator());
      return;
    }

    if (req.method === 'GET' && pathname === '/bridge/health') {
      const health = await probeHealth(2000);
      if (!health) {
        sendJson(res, 503, { ok: false, error: 'Emulator bridge not running' });
        return;
      }
      sendJson(res, 200, health);
      return;
    }

    if (req.method === 'POST' && pathname === '/bridge/spider') {
      const body = await readJsonBody(req);
      if (state !== 'running') {
        if (!settings.autoStart) {
          sendJson(res, 503, { ok: false, error: '无头安卓模拟器未运行，请在设置页手动启动或开启自动唤醒' });
          return;
        }
        await startEmulator();
      }
      lastUsedAt = Date.now();
      const upstream = await fetch(`http://127.0.0.1:${LOCAL_FORWARD_PORT}/bridge/spider`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(text);
      return;
    }

    if (req.method === 'POST' && pathname === '/sync-pan-cookies') {
      const adbBin = resolveAdbBin();
      const serial = activeSerial || (adbBin ? await findBootedEmulatorSerial(adbBin) : null);
      if (!adbBin || !serial) {
        sendJson(res, 503, { ok: false, error: '无头安卓模拟器未运行' });
        return;
      }
      const result = await syncCatNodePanCookies(adbBin, serial);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // 透明流式转发 Android 模拟器内爬虫的 /proxy* 流媒体代理请求（支持 Range 与大文件流式传输）
    if (pathname.startsWith('/proxy')) {
      lastUsedAt = Date.now();
      streamProxyToLocalPort(LOCAL_FORWARD_PORT, `${urlObj.pathname}${urlObj.search}`, req, res);
      return;
    }

    // 透明流式转发模拟器内其它本地端口（如 GoProxy 6677 / AiWex 动态端口）
    const emuMatch = pathname.match(/^\/emu-proxy\/(\d+)(\/.*)?$/);
    if (emuMatch) {
      lastUsedAt = Date.now();
      const emuPort = Number.parseInt(emuMatch[1], 10);
      const localPort = await ensureEmuPortForward(emuPort);
      const subPath = `${emuMatch[2] || '/'}${urlObj.search || ''}`;
      streamProxyToLocalPort(localPort, subPath, req, res);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

process.on('SIGINT', () => {
  void stopEmulator().finally(() => process.exit(0));
});
process.on('SIGTERM', () => {
  void stopEmulator().finally(() => process.exit(0));
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.log(`[mac-jar-daemon] 已启动监听 http://${LISTEN_HOST}:${LISTEN_PORT} (AVD=${settings.avdName})`);
});
