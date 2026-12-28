import { parentPort, workerData } from 'node:worker_threads';
import { load } from 'cheerio/slim';

let serial = 0;
const waiting = new Map();
function request(url, options) {
  const id = ++serial;
  if (id > 12) throw Error('单次读取请求数过多');
  return new Promise(resolve => {
    waiting.set(id, resolve);
    parentPort.postMessage({ id, url, options });
  });
}
parentPort.on('message', ({ id, data }) => {
  waiting.get(id)?.(data);
  waiting.delete(id);
});

async function run() {
  const { type, rule, action, args } = workerData;
  if (type === 'legado') {
    const { legado } = await import('./legado.mjs');
    return legado(JSON.parse(rule), action, args, request);
  }

  // The only objects crossing the QuickJS boundary are strings, byte buffers and opaque DOM indexes.
  const { getQuickJS } = await import('quickjs-emscripten');
  const vm = (await getQuickJS()).newContext();
  vm.runtime.setMemoryLimit(48 * 1024 * 1024);
  vm.runtime.setMaxStackSize(768 * 1024);
  const nodes = [];
  function dom(op, index, value) {
    const node = nodes[index];
    switch (op) {
      case 'parse': return nodes.push(load(value).root()) - 1;
      case 'text': return node.text();
      case 'html': return node.html();
      case 'attributes': return node.attr() || {};
      case 'query':
      case 'children': {
        const items = op === 'children' ? node.children() : node.find(value);
        if (items.length + nodes.length > 30000) throw Error('页面过大');
        return Array.from(items, (_, i) => nodes.push(items.eq(i)) - 1);
      }
    }
  }
  vm.newFunction('__dom', input => {
    const result = dom(...JSON.parse(vm.getString(input)));
    return vm.newString(JSON.stringify(result ?? null));
  }).consume(fn => vm.setProp(vm.global, '__dom', fn));

  vm.newFunction('__decodeBase64', input => {
    const bytes = Buffer.from(vm.getString(input), 'base64');
    return vm.newArrayBuffer(Uint8Array.from(bytes).buffer);
  }).consume(fn => vm.setProp(vm.global, '__decodeBase64', fn));
  vm.newFunction('__decodeUtf8', input =>
    vm.getArrayBuffer(input).consume(bytes => vm.newString(new TextDecoder().decode(bytes.value)))
  ).consume(fn => vm.setProp(vm.global, '__decodeUtf8', fn));

  vm.newFunction('__request', input => {
    const [url, options] = JSON.parse(vm.getString(input));
    const deferred = vm.newPromise();
    request(url, options).then(data => {
      vm.newString(JSON.stringify(data)).consume(s => deferred.resolve(s));
      vm.runtime.executePendingJobs();
    });
    return deferred.handle;
  }).consume(fn => vm.setProp(vm.global, '__request', fn));
  const name = /class\s+([\w$]+)\s+extends\s+ComicSource\b/.exec(rule)?.[1];
  if (!name) throw Error('找不到 ComicSource 类');
  const { readFileSync } = await import('node:fs');
  const api = readFileSync(new URL('venera-api.js', import.meta.url), 'utf8');
  const code = api + '\n' + rule + '\n;invoke(new ' + name + '(),' + JSON.stringify(action) + ',' + JSON.stringify(args) + ').then(JSON.stringify)';
  const handle = vm.unwrapResult(vm.evalCode(code));
  const pending = vm.resolvePromise(handle);
  vm.runtime.executePendingJobs();
  const result = vm.unwrapResult(await pending);
  return JSON.parse(vm.getString(result));
}

try {
  parentPort.postMessage({ result: await run() });
} catch (error) {
  parentPort.postMessage({ error: String(error?.message || error).slice(0, 140) });
}
