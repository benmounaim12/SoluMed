# Solution Med — déploiement sur le serveur jalili (solumed.jalili.ma)

L'application tourne derrière le Caddy de `~/gestion` (fichier `docker-compose.jalili.yml` du dépôt JIGROUPE), sur le réseau Docker `jalili_web`.

## 1. DNS
Zone jalili.ma : enregistrement `A` `solumed` → IP du serveur jalili.

## 2. Caddy (une fois)
```
cd ~/gestion && git pull
docker compose -f docker-compose.jalili.yml up -d --force-recreate caddy
```
Le bloc `solumed.jalili.ma` est déjà dans `deploy/Caddyfile.jalili` (adresse modifiable par `SOLUMED_DOMAIN` dans `~/gestion/.env`).

## 3. Application
```
cd ~ && git clone https://github.com/benmounaim12/SoluMed.git solumed && cd ~/solumed
cp deploy/env.production.example .env
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/; s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 24)/" .env
nano .env          # ADMIN_EMAIL, ADMIN_PASSWORD (12 caractères min.), ADMIN_NOM
chmod 600 .env
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f solumed     # « API prête », puis Ctrl+C
```
Ouvrir https://solumed.jalili.ma et se connecter avec ADMIN_EMAIL / ADMIN_PASSWORD (base vide).

## 4. Premiers réglages
1. Paramètres : raison sociale, ICE, RC, adresse, RIB (en-tête des factures).
2. Banque : comptes bancaires et caisse, avec le solde de départ.
3. Fournisseurs : les carrières.
4. Flotte : matériaux (prix de vente et d'achat), chauffeurs (prime par voyage), camions (capacité, chauffeur habituel, sous-traitant éventuel).
5. Location : parc d'engins (tarifs jour, mois, heure, caution).
6. Clients, puis tarifs négociés (Flotte → Tarifs clients).
7. Utilisateurs : rôle « Dispatcheur » pour la saisie des voyages et du gasoil.

## Mises à jour
```
cd ~/solumed && git pull && docker compose -f docker-compose.prod.yml up -d --build
```

## Démonstration (test uniquement)
`SEED_DEMO=true` dans `docker-compose.prod.yml` charge des données fictives (comptes `gerant@exemple.ma`, `dispatch@exemple.ma`, mot de passe `Demo2026!`). À ne jamais utiliser pour les vraies saisies.
