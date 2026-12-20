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
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (
            norm.includes('/src/render/') ||
            norm.includes('/src/ui/palette.js') ||
            norm.includes('/src/ui/spriteAtlas.js')
          ) {
            return 'gfx';
          }
          return undefined;
        }
      }
    }
  }
});
