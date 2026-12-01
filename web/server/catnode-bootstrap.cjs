// Cat 配置包宿主脚本（复用于 Web 后端 Node 子进程）
// 用法: node catnode-bootstrap.cjs <dataDir> [parentPid]
//
// 1. 在 127.0.0.1 随机端口启动控制服务，端口写入 <dataDir>/control.port。
// 2. POST /run {"path": "<目录>"}：停止旧配置包，require <目录>/index.js 并以
//    <目录>/index.config.js 为配置调用 start()，等配置包的 HTTP 服务开始监听后返回 {"port": n}。
// 3. GET /status：返回当前配置包服务端口，未运行时为 0。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { builtinModules } = require('module');

[...builtinModules].sort((a, b) => Number(a.startsWith('_')) - Number(b.startsWith('_'))).forEach(mod => {
  if (mod !== 'trace_events') {
    try {
      globalThis[mod] = require(mod);
    } catch {
      // 忽略当前 Node 不可用的内置模块
    }
  }
});

const dataDir = process.argv[2] || process.cwd();
process.env.NODE_PATH = dataDir;
process.chdir(dataDir);

const parentPid = Number(process.argv[3]);
if (parentPid > 0) {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      process.exit(0);
    }
  }, 2000).unref();
}

let sourceModule = null;
let serverPort = 0;
let listeningWaiters = [];

globalThis.catDartServerPort = () => 0;

globalThis.catServerFactory = handle => {
  const server = http.createServer((req, res) => handle(req, res));
  server.on('listening', () => {
    serverPort = server.address().port;
    console.log('[catnode] Cat bundle listening on ' + serverPort);
    listeningWaiters.splice(0).forEach(resolve => resolve(serverPort));
  });
  return server;
};

async function runBundle(dir) {
  try {
    await sourceModule?.stop?.();
  } catch (e) {
    console.warn('[catnode] stop error', e);
  }
  sourceModule = null;
  serverPort = 0;

  const listening = new Promise((resolve, reject) => {
    listeningWaiters.push(resolve);
    setTimeout(() => reject(new Error('配置包服务启动超时')), 30000);
  });

  const indexPath = path.join(dir, 'index.js');
  const configPath = path.join(dir, 'index.config.js');
  delete require.cache[require.resolve(indexPath)];
  delete require.cache[require.resolve(configPath)];
  sourceModule = require(indexPath);
  const config = require(configPath);
  Promise.resolve(sourceModule.start(config.default || config)).catch(e => {
    console.error('[catnode] start error', e);
  });
  return listening;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => (body += chunk));
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const control = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.method === 'POST' && req.url === '/run') {
      const { path: dir } = JSON.parse(await readBody(req));
      send(200, { port: await runBundle(dir) });
    } else if (req.method === 'GET' && req.url === '/status') {
      send(200, { port: serverPort });
    } else {
      send(404, { error: 'not found' });
    }
  } catch (e) {
    console.error('[catnode] control error', e);
    send(500, { error: String((e && e.message) || e) });
  }
});

control.listen(0, '127.0.0.1', () => {
  const portFile = path.join(dataDir, 'control.port');
  fs.writeFileSync(portFile + '.tmp', String(control.address().port));
  fs.renameSync(portFile + '.tmp', portFile);
  console.log('[catnode] Control listening on ' + control.address().port);
});

process.on('uncaughtException', err => {
  console.error('[catnode] uncaughtException:', err && err.stack ? err.stack : err);
});

process.on('unhandledRejection', err => {
  console.error('[catnode] unhandledRejection:', err);
});
