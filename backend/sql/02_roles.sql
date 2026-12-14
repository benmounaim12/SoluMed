-- ============================================================================
-- Droits et rôles de départ (le gérant peut les modifier et en créer d'autres)
-- Module × action. Deux modules spéciaux :
--   prix_achat   : voir les prix d'achat, coûts et marges
--   derogations  : valider une vente hors règles (sans stock, sous le prix d'achat, au-delà du plafond)
-- ============================================================================

INSERT INTO permissions (module, action)
SELECT m, a
FROM unnest(ARRAY['articles','stock','clients','fournisseurs','ventes','comptoir','achats','reglements']) AS m,
     unnest(ARRAY['voir','creer','modifier','valider','supprimer','exporter']) AS a;

INSERT INTO permissions (module, action) VALUES
  ('tableau_de_bord','voir'),
  ('rapports','voir'), ('rapports','exporter'),
  ('prix_achat','voir'),
  ('derogations','valider'),
  ('journal','voir'), ('journal','exporter'),
  ('parametres','voir'), ('parametres','modifier'),
  ('utilisateurs','voir'), ('utilisateurs','creer'), ('utilisateurs','modifier'), ('utilisateurs','supprimer'),
  ('roles','voir'), ('roles','creer'), ('roles','modifier'), ('roles','supprimer');

INSERT INTO roles (code, libelle, description, predefini) VALUES
 ('gerant',     'Gérant',            'Accès complet, y compris marges, dérogations, utilisateurs et rôles', TRUE),
 ('commercial', 'Commercial',        'Clients, devis, commandes, BL et factures ; pas de prix d''achat',      TRUE),
 ('caissier',   'Caissier comptoir', 'Vente au comptoir, tickets et encaissements',                         TRUE),
 ('magasinier', 'Magasinier',        'Articles, stock, réceptions, BL et inventaire',                       TRUE),
 ('comptable',  'Comptable',         'Factures, avoirs, règlements, relevés et exports',                    TRUE);

-- Gérant : tout
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.code = 'gerant';

-- Commercial
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'commercial' AND (
      (p.module IN ('clients','ventes') AND p.action <> 'supprimer')
   OR (p.module IN ('articles','stock','reglements') AND p.action = 'voir')
   OR (p.module = 'tableau_de_bord'));

-- Caissier comptoir
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'caissier' AND (
      (p.module = 'comptoir' AND p.action IN ('voir','creer','valider'))
   OR (p.module = 'reglements' AND p.action IN ('voir','creer'))
   OR (p.module IN ('articles','stock','clients') AND p.action = 'voir'));

-- Magasinier
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'magasinier' AND (
      (p.module IN ('articles','stock') AND p.action <> 'supprimer')
   OR (p.module = 'achats' AND p.action IN ('voir','creer','modifier','valider'))
   OR (p.module = 'ventes' AND p.action = 'voir')
   OR (p.module = 'fournisseurs' AND p.action = 'voir'));

-- Comptable
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'comptable' AND (
      (p.module IN ('reglements') AND p.action <> 'supprimer')
   OR (p.module IN ('ventes','achats','clients','fournisseurs') AND p.action IN ('voir','exporter'))
   OR (p.module IN ('articles','stock') AND p.action = 'voir')
   OR (p.module IN ('rapports','tableau_de_bord','prix_achat')));
