-- ============================================================================
-- Deux activités en plus du magasin : location d'engins et atelier mécanique.
-- Mêmes clients et même société ; factures et avoirs dans des séries séparées :
--   magasin FA / AV · location FL / AL · atelier FT / AT
-- Contrats de location CL, ordres de réparation OR.
-- ============================================================================

-- Activité d'un document de vente (le magasin reste la valeur par défaut)
ALTER TABLE documents_vente ADD COLUMN activite text NOT NULL DEFAULT 'magasin' CHECK (activite IN ('magasin', 'location', 'atelier'));
CREATE INDEX ix_docvente_activite ON documents_vente (activite, type, date DESC);

CREATE OR REPLACE FUNCTION prochain_numero(p_type text, p_date date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  a int := extract(year FROM p_date)::int;
  n int;
  prefixe text := CASE p_type WHEN 'devis' THEN 'DV' WHEN 'commande' THEN 'BC' WHEN 'bl' THEN 'BL'
                    WHEN 'facture' THEN 'FA' WHEN 'avoir' THEN 'AV' WHEN 'ticket' THEN 'TK'
                    WHEN 'facture_location' THEN 'FL' WHEN 'avoir_location' THEN 'AL'
                    WHEN 'facture_atelier' THEN 'FT' WHEN 'avoir_atelier' THEN 'AT'
                    WHEN 'contrat_location' THEN 'CL' WHEN 'ordre_reparation' THEN 'OR'
                    WHEN 'commande_fournisseur' THEN 'CF' WHEN 'reception' THEN 'BR' WHEN 'facture_fournisseur' THEN 'FF' ELSE upper(p_type) END;
BEGIN
  INSERT INTO sequences_documents (type, annee, dernier) VALUES (p_type, a, 1)
  ON CONFLICT (type, annee) DO UPDATE SET dernier = sequences_documents.dernier + 1
  RETURNING dernier INTO n;
  RETURN prefixe || '-' || a || '-' || lpad(n::text, 5, '0');
END $$;

-- ---------------------------------------------------------------- Parc d'engins de location
CREATE TABLE engins (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL,                     -- ex. PEL-01
  designation     text NOT NULL,                     -- ex. Mini-pelle 3,5 t
  categorie       text,                              -- pelle, chargeuse, compacteur, nacelle…
  marque          text,
  modele          text,
  numero_serie    text,
  immatriculation text,
  annee           int CHECK (annee IS NULL OR annee BETWEEN 1950 AND 2100),
  compteur_heures numeric(10,1) NOT NULL DEFAULT 0 CHECK (compteur_heures >= 0),
  tarif_jour      numeric(12,2) CHECK (tarif_jour >= 0),
  tarif_mois      numeric(12,2) CHECK (tarif_mois >= 0),
  tarif_heure     numeric(12,2) CHECK (tarif_heure >= 0),
  tarif_operateur_jour numeric(12,2) CHECK (tarif_operateur_jour >= 0),
  caution_defaut  numeric(12,2) CHECK (caution_defaut >= 0),
  hors_service    boolean NOT NULL DEFAULT FALSE,    -- immobilisé (en plus des statuts calculés : loué, à l'atelier)
  notes           text,
  actif           boolean NOT NULL DEFAULT TRUE,
  cree_le         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_engin_code ON engins (lower(code));

-- ---------------------------------------------------------------- Contrats de location
CREATE TABLE contrats_location (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero            text UNIQUE,                     -- CL-AAAA-00001, attribué à la sortie de l'engin
  statut            text NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'en_cours', 'clos', 'annule')),
  client_id         uuid NOT NULL REFERENCES clients(id),
  engin_id          uuid NOT NULL REFERENCES engins(id),
  chantier          text,                            -- lieu d'utilisation
  mode_tarif        text NOT NULL DEFAULT 'jour' CHECK (mode_tarif IN ('jour', 'mois', 'heure')),
  prix_unitaire     numeric(12,2) NOT NULL DEFAULT 0 CHECK (prix_unitaire >= 0),   -- HT par jour, par mois ou par heure
  minimum_heures_jour numeric(5,1) CHECK (minimum_heures_jour >= 0),               -- tarif à l'heure : minimum facturé par jour
  avec_operateur    boolean NOT NULL DEFAULT FALSE,
  prix_operateur_jour numeric(12,2) NOT NULL DEFAULT 0 CHECK (prix_operateur_jour >= 0),
  transport_ht      numeric(12,2) NOT NULL DEFAULT 0 CHECK (transport_ht >= 0),    -- aller + retour, facturé une fois
  taux_tva          numeric(5,2) NOT NULL DEFAULT 20,
  date_sortie       date NOT NULL DEFAULT current_date,
  date_retour_prevue date,
  date_retour       date,
  compteur_sortie   numeric(10,1),
  compteur_retour   numeric(10,1),
  carburant_ht      numeric(12,2) NOT NULL DEFAULT 0 CHECK (carburant_ht >= 0),    -- gasoil refacturé au retour
  -- caution (dépôt de garantie, hors chiffre d'affaires)
  caution_montant   numeric(12,2) NOT NULL DEFAULT 0 CHECK (caution_montant >= 0),
  caution_mode      text CHECK (caution_mode IN ('especes', 'cheque', 'lcn', 'virement', 'carte')),
  caution_reference text,
  caution_statut    text NOT NULL DEFAULT 'aucune' CHECK (caution_statut IN ('aucune', 'encaissee', 'restituee', 'retenue')),
  caution_le        date,
  etat_sortie       text,                            -- état constaté à la sortie
  etat_retour       text,
  notes             text,
  cree_par          uuid REFERENCES utilisateurs(id),
  cree_le           timestamptz NOT NULL DEFAULT now(),
  CHECK (date_retour IS NULL OR date_retour >= date_sortie),
  CHECK (statut = 'brouillon' OR statut = 'annule' OR numero IS NOT NULL)
);
CREATE INDEX ix_contrat_engin ON contrats_location (engin_id, statut);
CREATE INDEX ix_contrat_client ON contrats_location (client_id);
-- Un engin ne peut être sorti que sur un seul contrat à la fois
CREATE UNIQUE INDEX uq_contrat_engin_en_cours ON contrats_location (engin_id) WHERE statut = 'en_cours';

-- Factures émises sur un contrat (une location longue est facturée par périodes)
CREATE TABLE contrat_factures (
  contrat_id   uuid NOT NULL REFERENCES contrats_location(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES documents_vente(id) ON DELETE CASCADE,
  du           date NOT NULL,
  au           date NOT NULL,
  compteur_du  numeric(10,1),
  compteur_au  numeric(10,1),
  finale       boolean NOT NULL DEFAULT FALSE,       -- inclut transport et carburant
  PRIMARY KEY (contrat_id, document_id)
);

-- ---------------------------------------------------------------- Atelier mécanique
CREATE TABLE ordres_reparation (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero            text UNIQUE,                     -- OR-AAAA-00001, attribué à l'ouverture
  statut            text NOT NULL DEFAULT 'ouvert' CHECK (statut IN ('ouvert', 'en_cours', 'termine', 'facture', 'annule')),
  pour              text NOT NULL CHECK (pour IN ('client', 'parc')),      -- engin d'un client ou de notre parc de location
  client_id         uuid REFERENCES clients(id),
  engin_id          uuid REFERENCES engins(id),
  -- engin du client (texte libre)
  vehicule          text,                            -- ex. Chargeuse CAT 950H
  immatriculation   text,
  numero_serie      text,
  compteur          numeric(10,1),
  date_entree       date NOT NULL DEFAULT current_date,
  date_sortie_prevue date,
  date_sortie       date,
  panne             text,                            -- panne déclarée
  diagnostic        text,
  travaux           text,                            -- travaux réalisés
  mecaniciens       text,
  taux_horaire_ht   numeric(12,2) NOT NULL DEFAULT 0 CHECK (taux_horaire_ht >= 0),
  cout_horaire      numeric(12,2) NOT NULL DEFAULT 0 CHECK (cout_horaire >= 0),   -- coût interne (réparations du parc)
  facture_id        uuid REFERENCES documents_vente(id),
  notes             text,
  cree_par          uuid REFERENCES utilisateurs(id),
  cree_le           timestamptz NOT NULL DEFAULT now(),
  CHECK ((pour = 'client' AND client_id IS NOT NULL) OR (pour = 'parc' AND engin_id IS NOT NULL))
);
CREATE INDEX ix_or_statut ON ordres_reparation (statut, date_entree DESC);
CREATE INDEX ix_or_engin ON ordres_reparation (engin_id);

-- Lignes : pièces (sortent du stock du magasin dès qu'elles sont posées) et main-d'œuvre
CREATE TABLE lignes_reparation (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordre_id         uuid NOT NULL REFERENCES ordres_reparation(id) ON DELETE CASCADE,
  nature           text NOT NULL CHECK (nature IN ('piece', 'main_oeuvre', 'divers')),
  article_id       uuid REFERENCES articles(id),
  designation      text NOT NULL,
  quantite         numeric(12,2) NOT NULL CHECK (quantite > 0),     -- pièces : quantité ; main-d'œuvre : heures
  prix_unitaire_ht numeric(12,2) NOT NULL DEFAULT 0 CHECK (prix_unitaire_ht >= 0),
  remise_pct       numeric(5,2)  NOT NULL DEFAULT 0 CHECK (remise_pct >= 0 AND remise_pct <= 100),
  taux_tva         numeric(5,2)  NOT NULL DEFAULT 20,
  cout_unitaire    numeric(14,4),                    -- CMUP de la pièce à la sortie, ou coût horaire
  date             date NOT NULL DEFAULT current_date,
  utilisateur_id   uuid REFERENCES utilisateurs(id),
  cree_le          timestamptz NOT NULL DEFAULT now(),
  CHECK (nature <> 'piece' OR article_id IS NOT NULL)
);
CREATE INDEX ix_lignes_rep_ordre ON lignes_reparation (ordre_id, cree_le);

-- Mouvements de stock de l'atelier
ALTER TABLE mouvements_stock DROP CONSTRAINT IF EXISTS mouvements_stock_type_check;
ALTER TABLE mouvements_stock ADD CONSTRAINT mouvements_stock_type_check
  CHECK (type IN ('initial', 'reception', 'livraison', 'ticket', 'avoir', 'ajustement', 'inventaire', 'atelier'));
ALTER TABLE mouvements_stock ADD COLUMN ordre_reparation_id uuid REFERENCES ordres_reparation(id);
CREATE INDEX ix_mvt_or ON mouvements_stock (ordre_reparation_id);

-- ---------------------------------------------------------------- Droits
INSERT INTO permissions (module, action)
SELECT m, a FROM unnest(ARRAY['location', 'atelier']) AS m, unnest(ARRAY['voir', 'creer', 'modifier', 'valider', 'supprimer', 'exporter']) AS a
ON CONFLICT DO NOTHING;
INSERT INTO permissions (module, action)
SELECT 'parc', a FROM unnest(ARRAY['voir', 'creer', 'modifier', 'supprimer']) AS a
ON CONFLICT DO NOTHING;

-- Gérant : tout ; comptable : consultation ; commercial : location ; magasinier : consultation de l'atelier
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE p.module IN ('location', 'atelier', 'parc') AND (
      r.code = 'gerant'
   OR (r.code = 'comptable' AND p.action IN ('voir', 'exporter'))
   OR (r.code = 'commercial' AND ((p.module = 'location' AND p.action <> 'supprimer') OR (p.module = 'parc' AND p.action = 'voir')))
   OR (r.code = 'magasinier' AND p.module = 'atelier' AND p.action = 'voir'))
ON CONFLICT DO NOTHING;

-- Rôle Chef d'atelier : ordres de réparation, pièces posées, parc en lecture
INSERT INTO roles (code, libelle, description, predefini)
VALUES ('chef_atelier', 'Chef d''atelier', 'Ordres de réparation, pièces et main-d''œuvre ; consultation du parc et du stock', TRUE)
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'chef_atelier' AND (
      (p.module = 'atelier' AND p.action IN ('voir', 'creer', 'modifier', 'valider'))
   OR (p.module IN ('parc', 'articles', 'stock', 'clients') AND p.action = 'voir'))
ON CONFLICT DO NOTHING;

-- Atelier : taux horaire facturé et coût horaire interne par défaut (modifiables sur chaque ordre)
ALTER TABLE parametres_societe ADD COLUMN taux_horaire_atelier numeric(12,2) NOT NULL DEFAULT 0 CHECK (taux_horaire_atelier >= 0),
                               ADD COLUMN cout_horaire_atelier numeric(12,2) NOT NULL DEFAULT 0 CHECK (cout_horaire_atelier >= 0);
