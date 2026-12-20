import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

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

export default defineConfig({
  plugins: [react(), tailwindcss(), serveAvPlayerAssets()],
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      '/catnode': {
        target: apiTarget,
        changeOrigin: true,
      },
      '/website': {
        target: apiTarget,
        changeOrigin: true,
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
