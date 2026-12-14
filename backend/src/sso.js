// Connexion directe depuis JIM Cockpit (groupe.jalili.ma) : laissez-passer signé, valable 60 secondes, à usage unique.
// Clé de signature dérivée de GROUPE_TOKEN et liée au nom de domaine de cette application ; aucun mot de passe n'est transmis.
import { Router } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { q } from './db.js';
import { wrap } from './util.js';
import { setSession } from './auth.js';
import { loadContext } from './perms.js';
import { journaliser } from './audit.js';

export const ssoRouter = Router();
const utilises = new Map();   // identifiant du laissez-passer → expiration (usage unique)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(res, message) {
  res.status(400).type('html').send(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connexion</title><body style="font-family:system-ui,sans-serif;background:#F2F5F9;color:#0F1B2D;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
<div style="background:#fff;border:1px solid #D7DFEA;border-radius:14px;padding:28px 32px;max-width:440px"><h2 style="margin:0 0 10px">Connexion directe impossible</h2>
<p style="color:#566579;line-height:1.5">${esc(message)}</p><p><a href="/" style="color:#123F7A;font-weight:600">Se connecter avec son mot de passe</a></p></div></body></html>`);
}

ssoRouter.get('/auth/sso', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const secret = process.env.GROUPE_TOKEN;
  if (!secret || secret.length < 32) return page(res, 'La connexion directe depuis JIM Cockpit n\'est pas activée sur cette application.');
  const [charge, sig] = String(req.query.jeton || '').split('.');
  if (!charge || !sig) return page(res, 'Lien de connexion incomplet.');
  const cle = createHmac('sha256', secret).update(`sso|${String(req.get('host') || '').toLowerCase()}`).digest();
  const attendu = Buffer.from(createHmac('sha256', cle).update(charge).digest('base64url')), recu = Buffer.from(sig);
  if (attendu.length !== recu.length || !timingSafeEqual(attendu, recu)) return page(res, 'Lien de connexion invalide.');
  let d; try { d = JSON.parse(Buffer.from(charge, 'base64url').toString('utf8')); } catch { return page(res, 'Lien de connexion invalide.'); }
  const now = Date.now();
  if (!d.exp || d.exp < now || d.exp > now + 120_000) return page(res, 'Ce lien a expiré. Repassez par JIM Cockpit.');
  for (const [k, e] of utilises) if (e < now) utilises.delete(k);
  if (!d.n || utilises.has(d.n)) return page(res, 'Ce lien a déjà été utilisé. Repassez par JIM Cockpit.');
  utilises.set(d.n, d.exp);
  const u = (await q('SELECT id FROM utilisateurs WHERE lower(email) = $1 AND actif', [String(d.email || '').toLowerCase()])).rows[0];
  const ctx = u && await loadContext(u.id);
  if (!ctx) return page(res, `Aucun compte actif pour ${d.email} dans cette application.`);
  setSession(res, u.id);
  await journaliser(ctx, { action: 'connexion', entite: 'utilisateur', entiteId: u.id, libelle: 'Connexion directe depuis JIM Cockpit' });
  const suite = String(req.query.suite || '/');
  res.redirect(302, /^\/(?![/\\])[^\s]*$/.test(suite) ? suite : '/');
}));
