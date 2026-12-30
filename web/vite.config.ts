import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { transform } from 'lightningcss';
import postcss from 'postcss';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiTarget = `http://127.0.0.1:${process.env.PORT || 7979}`;

/**
 * 将 @libmedia/avplayer 预编译的 ESM 及动态子 chunk 暴露到 /vendor/avplayer/，
 * 避免 Rollup 重打包破坏其内部的 webpack 动态 chunk 加载路径，并实现按需加载（零首屏开销）。
 */
function serveAvPlayerAssets(): Plugin {
  const srcDir = path.resolve(__dirname, 'node_modules/@libmedia/avplayer/dist/esm');
  const urlPrefix = '/vendor/avplayer/';
  return {
    name: 'serve-libmedia-avplayer',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url || '').split('?')[0];
        if (!reqPath.startsWith(urlPrefix)) return next();
        const fileName = path.basename(reqPath.slice(urlPrefix.length));
        if (!fileName || !fileName.endsWith('.js')) return next();
        const fullPath = path.join(srcDir, fileName);
        if (!fs.existsSync(fullPath)) return next();
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        fs.createReadStream(fullPath).pipe(res);
      });
    },
    closeBundle() {
      if (!fs.existsSync(srcDir)) return;
      const outDir = path.resolve(__dirname, 'dist/vendor/avplayer');
      fs.mkdirSync(outDir, { recursive: true });
      for (const file of fs.readdirSync(srcDir)) {
        if (!file.endsWith('.js')) continue;
        fs.copyFileSync(path.join(srcDir, file), path.join(outDir, file));
      }
    },
  };
}

// 旧 Android WebView 会整块忽略 @layer，导致播放器失去定位、弹幕画布按自身像素不断放大。
// 从同一份入口样式生成兼容文件，仅不支持 CSS 分层的内核加载。
function webViewStyles(): Plugin {
  return {
    name: 'cinebox-webview-styles',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const page = bundle['index.html'];
        const css = Object.values(bundle).find(
          file => file.fileName.startsWith('assets/index-') && file.fileName.endsWith('.css'),
        );
        if (page?.type !== 'asset' || css?.type !== 'asset') return;
        const root = postcss.parse(Buffer.from(css.source).toString());
        root.walkAtRules('layer', rule => {
          if (rule.nodes) rule.replaceWith(...rule.nodes);
          else rule.remove();
        });
        const { code } = transform({
          filename: css.fileName,
          code: Buffer.from(root.toString()),
          targets: { chrome: 83 << 16 },
          minify: true,
        });
        const ref = this.emitFile({ type: 'asset', name: 'webview.css', source: code });
        const legacy = this.getFileName(ref);
        const script = `<script>if(!("CSSLayerBlockRule" in window))document.querySelector('link[href="/${css.fileName}"]').href="/${legacy}"</script>`;
        page.source = page.source.toString().replace('</head>', script + '</head>');
      },
    },
  };
}

function offlineReader(): Plugin {
  return {
    name: 'cinebox-offline-reader',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const files = new Set(['/index.html', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/manifest.webmanifest']);
        function collect(name: string, includeDynamic = false) {
          if (files.has('/' + name)) return;
          files.add('/' + name);
          const chunk = bundle[name];
          if (chunk?.type === 'chunk') {
            chunk.imports.forEach(imp => collect(imp, includeDynamic));
            if (includeDynamic) {
              chunk.dynamicImports
                .filter(imp => !/opencc|t2cn|cn2t/i.test(imp))
                .forEach(imp => collect(imp, true));
            }
          }
        }
        const offlineChunkNames = new Set([
          'ReadingPage',
          'OfflineHubPage',
          'MusicPlayerBar',
          'MusicNowPlayingOverlay',
          'MusicSoundPanel',
        ]);
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === 'chunk' && (chunk.isEntry || offlineChunkNames.has(chunk.name))) {
            collect(chunk.fileName, chunk.name === 'ReadingPage');
          }
          if (/^assets\/(index|ReadingPage|OfflineHubPage|webview)-.*\.css$/.test(chunk.fileName)) collect(chunk.fileName);
        }
        for (const name of fs.readdirSync(path.join(__dirname, 'public/reading'))) files.add('/reading/' + name);
        const shell = JSON.stringify([...files]);
        const worker = fs.readFileSync(path.join(__dirname, 'src/reading-worker.js'), 'utf8');
        const version = createHash('sha256').update(shell + worker).digest('hex').slice(0, 16);
        this.emitFile({ type: 'asset', fileName: 'reading-worker.js', source: worker
          .replace('__READING_FILES__', shell).replace('__READING_BUILD__', JSON.stringify(version)) });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serveAvPlayerAssets(), webViewStyles(), offlineReader()],
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
      '/catnode': {
        target: apiTarget,
        changeOrigin: false,
      },
      '/website': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/hls.js/')) return 'engine-hls';
          if (id.includes('/mpegts.js/')) return 'engine-mpegts';
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/react-router') ||
            id.includes('/scheduler/') ||
            id.includes('/@tanstack/')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
});
