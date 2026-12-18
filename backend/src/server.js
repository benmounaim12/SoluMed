import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { requireAuth, csrfGuard } from './auth.js';
import { HttpError, pgMessage } from './util.js';
import { authRouter } from './routes/auth.js';
import { adminRouter } from './routes/admin.js';
import { catalogueRouter } from './routes/catalogue.js';
import { stockRouter } from './routes/stock.js';
import { tiersRouter } from './routes/tiers.js';
import { ventesRouter } from './routes/ventes.js';
import { comptoirRouter } from './routes/comptoir.js';
import { reglementsRouter } from './routes/reglements.js';
import { achatsRouter } from './routes/achats.js';
import { accueilRouter } from './routes/accueil.js';
import { locationRouter } from './routes/location.js';
import { atelierRouter } from './routes/atelier.js';
import { banqueRouter } from './routes/banque.js';
import { caisseRouter } from './routes/caisse.js';
import { voyagesRouter } from './routes/voyages.js';
import { groupeRouter } from './routes/groupe.js';
import { ssoRouter } from './sso.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"],
    } },
  }));
  // Outil interne : jamais dans les moteurs de recherche (en-tête sur toutes les réponses, API comprise)
  app.use((_req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet'); next(); });
  app.get('/robots.txt', (_req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));
  app.use(express.json({ limit: '10mb' }));   // import d'articles
  app.use(cookieParser());
  app.use('/api', csrfGuard);

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRouter);
  app.use('/api', groupeRouter, ssoRouter);   // portail du groupe : jeton GROUPE_TOKEN, avant l'authentification par session
  app.use('/api', requireAuth);
  app.use('/api', adminRouter, catalogueRouter, stockRouter, tiersRouter, ventesRouter, comptoirRouter, reglementsRouter, achatsRouter, accueilRouter, locationRouter, atelierRouter, banqueRouter, voyagesRouter, caisseRouter);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Route inconnue.')));

  // Interface Vue compilée (dossier public/), avec repli sur index.html
  const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  if (fs.existsSync(pub)) {
    app.use(express.static(pub, { maxAge: '1h', index: false }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(pub, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Envoi trop volumineux (10 Mo maximum).' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Requête invalide.' });
    const msg = pgMessage(err);
    if (msg) return res.status(400).json({ error: msg });
    console.error(err);
    res.status(500).json({ error: 'Erreur interne du serveur.' });
  });
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV === 'production') {
    const manquantes = ['DATABASE_URL', 'JWT_SECRET'].filter((k) => !process.env[k]);
    if (manquantes.length) { console.error(`ERREUR DE CONFIGURATION : variable(s) manquante(s) : ${manquantes.join(', ')}. Ajoute-les dans les variables du service.`); process.exit(1); }
  }
  console.log('Démarrage : connexion à la base et migrations…');
  const { migrate } = await import('../scripts/migrate.js');
  await migrate();
  const { bootstrap } = await import('./bootstrap.js');
  await bootstrap();
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`API prête sur le port ${port}`));
}
