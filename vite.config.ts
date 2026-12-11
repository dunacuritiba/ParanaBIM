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
        if (!match) {
          next();
          return;
        }
        const filePath = path.join(webIfcDir, match[1]);
        if (!fs.existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'application/wasm');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(filePath).pipe(res);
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
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), webIfcWasmPlugin()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: true
      }
    }
  },
  preview: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: true
      }
    }
  },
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
