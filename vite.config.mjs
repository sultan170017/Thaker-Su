import { defineConfig } from 'vite';
import { cpSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';

const pdfResources = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

export default defineConfig({
  root: 'web',
  base: './',
  publicDir: '../public',
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [{
    name: 'pdf-rendering-resources',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const match = /^\/pdf-resources\/(cmaps|standard_fonts|wasm|iccs)\/([\w.-]+)$/.exec(request.url);
        if (!match || match[2].startsWith('.')) return next();
        try {
          const asset = readFileSync(resolve('node_modules/pdfjs-dist', match[1], match[2]));
          response.setHeader('Content-Type', extname(match[2]) === '.wasm' ? 'application/wasm' : 'application/octet-stream');
          response.end(asset);
        } catch { next(); }
      });
    },
    closeBundle() {
      for (const directory of pdfResources) {
        cpSync(resolve('node_modules/pdfjs-dist', directory), resolve('dist/pdf-resources', directory), { recursive: true });
      }
    }
  }]
});
