import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webIfcDir = path.resolve(__dirname, 'node_modules/web-ifc');

function webIfcWasmPlugin(): Plugin {
  const wasmFiles = ['web-ifc.wasm', 'web-ifc-node.wasm'];

  return {
    name: 'paranabim-web-ifc-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        const match = cleanUrl.match(/\/wasm\/(web-ifc(?:-node)?\.wasm)$/);
        if (match) {
          const filePath = path.join(webIfcDir, match[1]);
          if (fs.existsSync(filePath)) {
            res.setHeader('Content-Type', 'application/wasm');
            res.setHeader('Cache-Control', 'public, max-age=3600');
            fs.createReadStream(filePath).pipe(res);
            return;
          }
        }
        if (/\/entrar\/?$/.test(cleanUrl)) {
          req.url = '/index.html';
        }
        next();
      });
    },
    configurePreviewServer(server) {
      const distDir = path.resolve(__dirname, 'dist');
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl.endsWith('/entrar/')) {
          const entrarHtml = path.join(distDir, 'entrar', 'index.html');
          if (fs.existsSync(entrarHtml)) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            fs.createReadStream(entrarHtml).pipe(res);
            return;
          }
        } else if (cleanUrl.endsWith('/entrar')) {
          const rootHtml = path.join(distDir, 'index.html');
          if (fs.existsSync(rootHtml)) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            fs.createReadStream(rootHtml).pipe(res);
            return;
          }
        }
        next();
      });
    },
    generateBundle() {
      for (const fileName of wasmFiles) {
        if (fileName === 'web-ifc-node.wasm') continue;
        const fullPath = path.join(webIfcDir, fileName);
        if (fs.existsSync(fullPath)) {
          this.emitFile({
            type: 'asset',
            fileName: `wasm/${fileName}`,
            source: fs.readFileSync(fullPath)
          });
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: '.nojekyll',
        source: ''
      });
    },
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const rootHtmlPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(rootHtmlPath)) return;
      const html = fs.readFileSync(rootHtmlPath, 'utf8');
      const entrarDir = path.join(distDir, 'entrar');
      fs.mkdirSync(entrarDir, { recursive: true });
      fs.writeFileSync(
        path.join(entrarDir, 'index.html'),
        html.replace('<head>', '<head>\n  <base href="../" />'),
        'utf8'
      );
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), webIfcWasmPlugin()],
  worker: {
    format: 'es'
  },
  optimizeDeps: {
    exclude: ['web-ifc']
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200
  }
});
