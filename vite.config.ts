import { defineConfig } from 'vite';
import { apiMiddleware } from './server/api.ts';

export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 5173 },
  plugins: [
    {
      name: 'studio-api',
      configureServer(server) {
        server.middlewares.use(apiMiddleware());
      },
    },
  ],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
