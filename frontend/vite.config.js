import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import fs from 'node:fs';

// Marque (société) : VITE_MARQUE=ghantrav → titre de page et images de frontend/marques/ghantrav/public
const marque = process.env.VITE_MARQUE || 'solumed';
const TITRES = { solumed: 'Solution Med — location d’engins BTP et tout-venant', ghantrav: 'Ghandouri Trav — location d’engins, transport et tout-venant' };
const dossierMarque = `marques/${marque}/public`;

export default defineConfig({
  plugins: [vue(), {
    name: 'marque',
    transformIndexHtml: (html) => html.replace(/<title>[^<]*<\/title>/, `<title>${TITRES[marque] || TITRES.solumed}</title>`),
    // les images de la marque remplacent celles du dossier public dans la version construite
    closeBundle() {
      if (marque === 'solumed' || !fs.existsSync(dossierMarque)) return;
      for (const f of fs.readdirSync(dossierMarque)) fs.copyFileSync(`${dossierMarque}/${f}`, `../backend/public/${f}`);
    },
  }],
  // polices servies en fichiers (pas en data: URI, refusées par la politique de sécurité)
  build: { outDir: '../backend/public', emptyOutDir: true, assetsInlineLimit: (f) => (/\.(woff2?|ttf)$/.test(f) ? false : undefined) },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
