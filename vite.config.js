import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  resolve: {
    alias: [
      { find: /^three$/, replacement: 'three/webgpu' }
    ],
    dedupe: ['three']
  },
  optimizeDeps: { exclude: ['three'] },
  build: { target: 'esnext', chunkSizeWarningLimit: 4000 }
});
