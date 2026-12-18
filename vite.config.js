import { defineConfig } from 'vite';

export default defineConfig({
  base: '/single-lineage/',
  server: {
    port: 5173,
    strictPort: true
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false
  }
});
