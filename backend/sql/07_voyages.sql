-- ============================================================================
-- Solution Med : livraison de tout-venant (voyages) en plus de la location d'engins BTP.
-- Le comptoir de pièces, le stock et l'atelier ne sont pas utilisés : leurs droits sont retirés.
-- Factures de voyages : série FV (avoirs AW).
-- ============================================================================
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE module IN ('comptoir', 'atelier', 'stock', 'articles', 'achats'));
-- « Prix d'achat : voir » sert ici à voir les coûts et les marges des voyages

ALTER TABLE documents_vente DROP CONSTRAINT documents_vente_activite_check;
ALTER TABLE documents_vente ADD CONSTRAINT documents_vente_activite_check CHECK (activite IN ('magasin', 'location', 'atelier', 'voyage'));

CREATE OR REPLACE FUNCTION prochain_numero(p_type text, p_date date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  a int := extract(year FROM p_date)::int;
  n int;
  prefixe text := CASE p_type WHEN 'devis' THEN 'DV' WHEN 'commande' THEN 'BC' WHEN 'bl' THEN 'BL'
                    WHEN 'facture' THEN 'FA' WHEN 'avoir' THEN 'AV' WHEN 'ticket' THEN 'TK'
                    WHEN 'facture_location' THEN 'FL' WHEN 'avoir_location' THEN 'AL'
                    WHEN 'facture_atelier' THEN 'FT' WHEN 'avoir_atelier' THEN 'AT'
                    WHEN 'facture_voyage' THEN 'FV' WHEN 'avoir_voyage' THEN 'AW' WHEN 'bon_voyage' THEN 'BV'
                    WHEN 'contrat_location' THEN 'CL' WHEN 'ordre_reparation' THEN 'OR'
                    WHEN 'commande_fournisseur' THEN 'CF' WHEN 'reception' THEN 'BR' WHEN 'facture_fournisseur' THEN 'FF' ELSE upper(p_type) END;
BEGIN
  INSERT INTO sequences_documents (type, annee, dernier) VALUES (p_type, a, 1)
  ON CONFLICT (type, annee) DO UPDATE SET dernier = sequences_documents.dernier + 1
  RETURNING dernier INTO n;
  RETURN prefixe || '-' || a || '-' || lpad(n::text, 5, '0');
END $$;

-- ---------------------------------------------------------------- Référentiels
CREATE TABLE materiaux (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL,                    -- TV-0315
  libelle          text NOT NULL,                    -- Tout-venant 0/31,5
  unite            text NOT NULL DEFAULT 'm3' CHECK (unite IN ('m3', 'tonne')),
  prix_vente_m3    numeric(12,2) CHECK (prix_vente_m3 >= 0),     -- prix par unité (m³ ou tonne)
  prix_achat_m3    numeric(12,2) CHECK (prix_achat_m3 >= 0),
  carriere_id      uuid REFERENCES fournisseurs(id),            -- carrière habituelle
  taux_tva         numeric(5,2) NOT NULL DEFAULT 20,
  actif            boolean NOT NULL DEFAULT TRUE,
  cree_le          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_materiau_code ON materiaux (lower(code));

CREATE TABLE chauffeurs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nom              text NOT NULL,
  telephone        text,
  cin              text,
  permis           text,
  prime_voyage     numeric(10,2) NOT NULL DEFAULT 0 CHECK (prime_voyage >= 0),   -- prime par voyage livré
  actif            boolean NOT NULL DEFAULT TRUE,
  cree_le          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE camions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL,                    -- CAM-01
  immatriculation  text NOT NULL,
  marque           text,
  capacite_m3      numeric(6,2) CHECK (capacite_m3 > 0),
  capacite_t       numeric(6,2) CHECK (capacite_t > 0),
  chauffeur_id     uuid REFERENCES chauffeurs(id),   -- chauffeur habituel
  sous_traitant    text,                             -- camion loué à un tiers (sinon : camion de la société)
  cout_voyage_st   numeric(10,2) CHECK (cout_voyage_st >= 0),    -- prix payé au sous-traitant par voyage
  actif            boolean NOT NULL DEFAULT TRUE,
  cree_le          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_camion_code ON camions (lower(code));

-- Tarifs négociés par client (et éventuellement par chantier) : remplacent le prix du matériau
CREATE TABLE tarifs_voyage (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id        uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  materiau_id      uuid NOT NULL REFERENCES materiaux(id) ON DELETE CASCADE,
  chantier         text,                              -- vide : tous les chantiers du client
  mode             text NOT NULL CHECK (mode IN ('voyage', 'm3', 'tonne')),
  prix             numeric(12,2) NOT NULL CHECK (prix >= 0),
  cree_le          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_tarif_client ON tarifs_voyage (client_id, materiau_id);

-- ---------------------------------------------------------------- Voyages (bons de livraison)
CREATE TABLE voyages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero           text UNIQUE NOT NULL,             -- BV-AAAA-00001
  date             date NOT NULL DEFAULT current_date,
  heure            time,
  statut           text NOT NULL DEFAULT 'livre' CHECK (statut IN ('prevu', 'livre', 'facture', 'annule')),
  client_id        uuid NOT NULL REFERENCES clients(id),
  chantier         text,                              -- lieu de livraison
  materiau_id      uuid NOT NULL REFERENCES materiaux(id),
  carriere_id      uuid REFERENCES fournisseurs(id),
  camion_id        uuid REFERENCES camions(id),
  chauffeur_id     uuid REFERENCES chauffeurs(id),
  mode             text NOT NULL CHECK (mode IN ('voyage', 'm3', 'tonne')),    -- base de facturation
  quantite         numeric(10,2) NOT NULL CHECK (quantite > 0),                -- 1 pour un prix au voyage
  volume_m3        numeric(10,2),                     -- quantité réelle chargée (information)
  poids_t          numeric(10,2),
  prix_unitaire    numeric(12,2) NOT NULL CHECK (prix_unitaire >= 0),         -- HT, selon le mode
  taux_tva         numeric(5,2) NOT NULL DEFAULT 20,
  -- coûts
  cout_materiau    numeric(12,2) NOT NULL DEFAULT 0 CHECK (cout_materiau >= 0),  -- achat à la carrière
  prime_chauffeur  numeric(10,2) NOT NULL DEFAULT 0 CHECK (prime_chauffeur >= 0),
  cout_transport_st numeric(10,2) NOT NULL DEFAULT 0 CHECK (cout_transport_st >= 0),  -- camion sous-traité
  bon_carriere     text,                              -- n° du bon de chargement / de pesée
  signe_par        text,                              -- réceptionnaire au chantier
  document_id      uuid REFERENCES documents_vente(id) ON DELETE SET NULL,     -- facture mensuelle
  notes            text,
  cree_par         uuid REFERENCES utilisateurs(id),
  cree_le          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_voyage_date ON voyages (date DESC);
CREATE INDEX ix_voyage_client ON voyages (client_id, date);
CREATE INDEX ix_voyage_camion ON voyages (camion_id, date);
CREATE INDEX ix_voyage_doc ON voyages (document_id);

-- ---------------------------------------------------------------- Gasoil
CREATE TABLE pleins_gasoil (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  camion_id        uuid REFERENCES camions(id),
  engin_id         uuid REFERENCES engins(id),        -- engin de location (si plein fait par la société)
  date             date NOT NULL DEFAULT current_date,
  litres           numeric(10,2) NOT NULL CHECK (litres > 0),
  montant          numeric(12,2) NOT NULL CHECK (montant >= 0),
  kilometrage      numeric(12,1),
  station          text,
  reference        text,
  cree_par         uuid REFERENCES utilisateurs(id),
  cree_le          timestamptz NOT NULL DEFAULT now(),
  CHECK (camion_id IS NOT NULL OR engin_id IS NOT NULL)
);
CREATE INDEX ix_gasoil_camion ON pleins_gasoil (camion_id, date);

-- ---------------------------------------------------------------- Droits
INSERT INTO permissions (module, action)
SELECT 'voyages', a FROM unnest(ARRAY['voir', 'creer', 'modifier', 'valider', 'supprimer', 'exporter']) a ON CONFLICT DO NOTHING;
INSERT INTO permissions (module, action)
SELECT 'flotte', a FROM unnest(ARRAY['voir', 'creer', 'modifier', 'supprimer']) a ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE p.module IN ('voyages', 'flotte') AND (
      r.code = 'gerant'
   OR (r.code = 'comptable' AND p.action IN ('voir', 'exporter'))
   OR (r.code = 'commercial' AND ((p.module = 'voyages' AND p.action IN ('voir', 'creer', 'modifier')) OR (p.module = 'flotte' AND p.action = 'voir'))))
ON CONFLICT DO NOTHING;

-- Rôle Pointeur / dispatcheur : saisit les voyages du jour et le gasoil
INSERT INTO roles (code, libelle, description, predefini)
VALUES ('dispatcheur', 'Dispatcheur', 'Saisie des voyages, des bons de livraison et du gasoil ; consultation des clients et de la flotte', TRUE)
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'dispatcheur' AND ((p.module = 'voyages' AND p.action IN ('voir', 'creer', 'modifier')) OR (p.module IN ('flotte', 'clients') AND p.action = 'voir'))
ON CONFLICT DO NOTHING;
