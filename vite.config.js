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
          if (norm.includes('/node_modules/@supabase/')) {
            return 'vendor-supabase';
          }
          if (
            norm.includes('/src/render/') ||
            norm.includes('/src/ui/palette.js') ||
            norm.includes('/src/ui/spriteAtlas.js') ||
            norm.includes('/src/ui/classSprites.js') ||
            norm.includes('/src/ui/monsterSprites.js') ||
            norm.includes('/src/ui/companionSprites.js')
          ) {
            return 'gfx';
          }
          if (
            norm.includes('/src/ui/proofTowerPanel.js') ||
            norm.includes('/src/ui/abyssRiftPanel.js') ||
            norm.includes('/src/ui/worldBossPanel.js') ||
            norm.includes('/src/ui/sanctuarySiegePanel.js') ||
            norm.includes('/src/ui/ancientRelicPanel.js') ||
            norm.includes('/src/ui/gmConsolePanel.js') ||
            norm.includes('/src/ui/dropCodexPanel.js') ||
            norm.includes('/src/ui/consignmentMarketPanel.js') ||
            norm.includes('/src/ui/craftingPanel.js') ||
            norm.includes('/src/ui/tacticalFormPanel.js') ||
            norm.includes('/src/ui/companionPanel.js')
          ) {
            return 'ui-panels';
          }
          return undefined;
        }
      }
    }
  }
});
