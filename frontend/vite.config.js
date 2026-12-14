import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  // polices servies en fichiers (pas en data: URI, refusées par la politique de sécurité)
  build: { outDir: '../backend/public', emptyOutDir: true, assetsInlineLimit: (f) => (/\.(woff2?|ttf)$/.test(f) ? false : undefined) },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
