-- ============================================================================
-- Gestion commerciale — pièces auto et engins
-- Une société, un dépôt. Le stock est la somme des mouvements ; il ne bouge qu'à
-- la livraison (BL, ticket), à la réception fournisseur, à l'avoir et à l'ajustement.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Référence normalisée pour la recherche : majuscules, sans espaces, tirets, points ni barres.
-- « 04152-YZZA6 », « 04152 YZZA6 » et « 04152yzza6 » donnent la même clé.
CREATE OR REPLACE FUNCTION norm_ref(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT upper(regexp_replace(coalesce(t, ''), '[\s\-\./_]', '', 'g')) $$;

-- ---------------------------------------------------------------- Utilisateurs et droits
CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  libelle     text NOT NULL,
  description text,
  predefini   boolean NOT NULL DEFAULT false
);

CREATE TABLE permissions (
  id     serial PRIMARY KEY,
  module text NOT NULL,
  action text NOT NULL,
  UNIQUE (module, action)
);

CREATE TABLE role_permissions (
  role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id int  NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE utilisateurs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nom          text NOT NULL,
  trigramme    text UNIQUE,
  email        text NOT NULL UNIQUE,
  mot_de_passe text NOT NULL,
  role_id      uuid NOT NULL REFERENCES roles(id),
  actif        boolean NOT NULL DEFAULT true,
  cree_le      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE journal_activite (
  id                    bigserial PRIMARY KEY,
  date                  timestamptz NOT NULL DEFAULT now(),
  utilisateur_id        uuid REFERENCES utilisateurs(id) ON DELETE SET NULL,
  utilisateur_nom       text,
  utilisateur_trigramme text,
  action                text NOT NULL,
  entite                text NOT NULL,
  entite_id             text,
  libelle               text NOT NULL,
  details               jsonb
);
CREATE INDEX ix_journal_date ON journal_activite (date DESC);

-- ---------------------------------------------------------------- Société (ligne unique)
CREATE TABLE parametres_societe (
  id                 int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  raison_sociale     text NOT NULL DEFAULT 'JAYA Machines',
  activite           text DEFAULT 'Vente de pièces de rechange auto et engins',
  adresse            text,
  ville              text,
  telephone          text,
  email              text,
  ice                text,
  identifiant_fiscal text,
  rc                 text,
  patente            text,
  cnss               text,
  banque             text,
  rib                text,
  pied_document      text,
  tva_defaut         numeric(5,2) NOT NULL DEFAULT 20,
  vente_sans_stock   boolean NOT NULL DEFAULT false,   -- autoriser une sortie au-delà du stock (rôle habilité)
  validite_devis_j   int NOT NULL DEFAULT 15
);
INSERT INTO parametres_societe (id) VALUES (1);

-- ---------------------------------------------------------------- Catalogue
CREATE TABLE familles (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  libelle text NOT NULL UNIQUE
);

CREATE TABLE marques (                       -- marques de pièces (fabricants)
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  libelle text NOT NULL UNIQUE
);

CREATE TABLE articles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference     text NOT NULL,                 -- référence interne
  designation   text NOT NULL,
  famille_id    uuid REFERENCES familles(id) ON DELETE SET NULL,
  marque_id     uuid REFERENCES marques(id) ON DELETE SET NULL,
  code_barres   text,
  emplacement   text,                          -- rayon / casier
  unite         text NOT NULL DEFAULT 'U',
  prix_achat    numeric(12,2) NOT NULL DEFAULT 0 CHECK (prix_achat >= 0),   -- dernier prix d'achat
  prix_vente_ht numeric(12,2) NOT NULL DEFAULT 0 CHECK (prix_vente_ht >= 0),
  taux_tva      numeric(5,2)  NOT NULL DEFAULT 20 CHECK (taux_tva >= 0 AND taux_tva <= 100),
  stock_min     numeric(12,2) NOT NULL DEFAULT 0 CHECK (stock_min >= 0),
  cmup          numeric(14,4) NOT NULL DEFAULT 0,  -- coût moyen unitaire pondéré
  actif         boolean NOT NULL DEFAULT true,
  notes         text,
  cree_le       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_article_reference ON articles (norm_ref(reference));
CREATE UNIQUE INDEX uq_article_code_barres ON articles (code_barres) WHERE code_barres IS NOT NULL;
CREATE INDEX ix_article_designation_trgm ON articles USING gin (designation gin_trgm_ops);

-- Références constructeur (OEM), équivalences d'autres marques, références fournisseurs
CREATE TABLE article_references (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  type       text NOT NULL CHECK (type IN ('oem', 'equivalent', 'fournisseur')),
  reference  text NOT NULL,
  marque     text,
  UNIQUE (article_id, type, reference)
);
CREATE INDEX ix_artref_norm ON article_references (norm_ref(reference));

-- Véhicules et engins (modèles) pour la compatibilité
CREATE TABLE vehicules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  categorie   text NOT NULL DEFAULT 'auto' CHECK (categorie IN ('auto', 'utilitaire', 'camion', 'engin_tp', 'agricole', 'manutention', 'autre')),
  marque      text NOT NULL,
  modele      text NOT NULL,
  motorisation text,
  annees      text,
  UNIQUE (marque, modele, motorisation)
);

CREATE TABLE article_compatibilites (
  article_id  uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  vehicule_id uuid NOT NULL REFERENCES vehicules(id) ON DELETE CASCADE,
  PRIMARY KEY (article_id, vehicule_id)
);

-- ---------------------------------------------------------------- Tiers
CREATE TABLE clients (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                 text NOT NULL UNIQUE,
  type                 text NOT NULL DEFAULT 'professionnel' CHECK (type IN ('professionnel', 'particulier', 'comptoir')),
  nom                  text NOT NULL,          -- raison sociale ou nom
  ice                  text,
  adresse              text,
  ville                text,
  telephone            text,
  email                text,
  remise_defaut        numeric(5,2) NOT NULL DEFAULT 0 CHECK (remise_defaut >= 0 AND remise_defaut <= 100),
  plafond_credit       numeric(14,2) CHECK (plafond_credit IS NULL OR plafond_credit >= 0),   -- vide = pas de plafond
  delai_paiement_j     int NOT NULL DEFAULT 0 CHECK (delai_paiement_j >= 0),
  actif                boolean NOT NULL DEFAULT true,
  notes                text,
  cree_le              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_client_nom_trgm ON clients USING gin (nom gin_trgm_ops);
-- Client « Comptoir » pour les ventes de passage
INSERT INTO clients (code, type, nom) VALUES ('COMPTOIR', 'comptoir', 'Client comptoir');

CREATE TABLE fournisseurs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  nom         text NOT NULL,
  ice         text,
  adresse     text,
  ville       text,
  pays        text DEFAULT 'Maroc',
  telephone   text,
  email       text,
  delai_paiement_j int NOT NULL DEFAULT 0 CHECK (delai_paiement_j >= 0),
  actif       boolean NOT NULL DEFAULT true,
  notes       text,
  cree_le     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Numérotation sans trou
-- Le compteur est incrémenté dans la transaction qui valide le document :
-- si la validation échoue, le numéro n'est pas consommé.
CREATE TABLE sequences_documents (
  type    text NOT NULL,
  annee   int  NOT NULL,
  dernier int  NOT NULL DEFAULT 0,
  PRIMARY KEY (type, annee)
);

CREATE OR REPLACE FUNCTION prochain_numero(p_type text, p_date date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  a int := extract(year FROM p_date)::int;
  n int;
  prefixe text := CASE p_type WHEN 'devis' THEN 'DV' WHEN 'commande' THEN 'BC' WHEN 'bl' THEN 'BL'
                    WHEN 'facture' THEN 'FA' WHEN 'avoir' THEN 'AV' WHEN 'ticket' THEN 'TK'
                    WHEN 'commande_fournisseur' THEN 'CF' WHEN 'reception' THEN 'BR' ELSE upper(p_type) END;
BEGIN
  INSERT INTO sequences_documents (type, annee, dernier) VALUES (p_type, a, 1)
  ON CONFLICT (type, annee) DO UPDATE SET dernier = sequences_documents.dernier + 1
  RETURNING dernier INTO n;
  RETURN prefixe || '-' || a || '-' || lpad(n::text, 5, '0');
END $$;

-- ---------------------------------------------------------------- Ventes
CREATE TABLE documents_vente (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL CHECK (type IN ('devis', 'commande', 'bl', 'facture', 'avoir', 'ticket')),
  numero          text UNIQUE,                 -- attribué à la validation
  statut          text NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'valide', 'annule')),
  date            date NOT NULL DEFAULT current_date,
  echeance        date,
  client_id       uuid NOT NULL REFERENCES clients(id),
  document_origine_id uuid REFERENCES documents_vente(id),   -- avoir → facture d'origine ; BL → commande…
  reference_client text,                       -- n° de commande du client
  mode_paiement   text,                        -- ticket : mode d'encaissement
  remise_globale_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (remise_globale_pct >= 0 AND remise_globale_pct <= 100),
  total_ht        numeric(14,2) NOT NULL DEFAULT 0,
  total_tva       numeric(14,2) NOT NULL DEFAULT 0,
  total_ttc       numeric(14,2) NOT NULL DEFAULT 0,
  notes           text,
  cree_par        uuid REFERENCES utilisateurs(id),
  cree_le         timestamptz NOT NULL DEFAULT now(),
  valide_par      uuid REFERENCES utilisateurs(id),
  valide_le       timestamptz,
  CONSTRAINT chk_numero_valide CHECK (statut = 'brouillon' OR numero IS NOT NULL)
);
CREATE INDEX ix_docvente_client ON documents_vente (client_id, date);
CREATE INDEX ix_docvente_type_date ON documents_vente (type, date DESC);

-- Plusieurs BL regroupés sur une facture, plusieurs BL issus d'une commande…
CREATE TABLE documents_vente_liens (
  source_id uuid NOT NULL REFERENCES documents_vente(id) ON DELETE CASCADE,
  cible_id  uuid NOT NULL REFERENCES documents_vente(id) ON DELETE CASCADE,
  PRIMARY KEY (source_id, cible_id),
  CHECK (source_id <> cible_id)
);

CREATE TABLE lignes_vente (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id       uuid NOT NULL REFERENCES documents_vente(id) ON DELETE CASCADE,
  ordre             int NOT NULL DEFAULT 0,
  article_id        uuid REFERENCES articles(id),
  designation       text NOT NULL,
  quantite          numeric(12,2) NOT NULL CHECK (quantite > 0),
  prix_unitaire_ht  numeric(12,2) NOT NULL CHECK (prix_unitaire_ht >= 0),
  remise_pct        numeric(5,2)  NOT NULL DEFAULT 0 CHECK (remise_pct >= 0 AND remise_pct <= 100),
  taux_tva          numeric(5,2)  NOT NULL DEFAULT 20,
  total_ht          numeric(14,2) NOT NULL DEFAULT 0,
  cout_unitaire     numeric(14,4)              -- CMUP au moment de la sortie (marge)
);
CREATE INDEX ix_lignes_vente_doc ON lignes_vente (document_id, ordre);

-- ---------------------------------------------------------------- Achats
CREATE TABLE documents_achat (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL CHECK (type IN ('commande_fournisseur', 'reception', 'facture_fournisseur')),
  numero          text UNIQUE,                 -- interne (CF-, BR-) ; la facture fournisseur garde le n° du fournisseur
  numero_fournisseur text,
  statut          text NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'valide', 'annule')),
  date            date NOT NULL DEFAULT current_date,
  echeance        date,
  fournisseur_id  uuid NOT NULL REFERENCES fournisseurs(id),
  document_origine_id uuid REFERENCES documents_achat(id),
  frais_approche  numeric(14,2) NOT NULL DEFAULT 0 CHECK (frais_approche >= 0),   -- réparti sur le coût des lignes
  total_ht        numeric(14,2) NOT NULL DEFAULT 0,
  total_tva       numeric(14,2) NOT NULL DEFAULT 0,
  total_ttc       numeric(14,2) NOT NULL DEFAULT 0,
  notes           text,
  cree_par        uuid REFERENCES utilisateurs(id),
  cree_le         timestamptz NOT NULL DEFAULT now(),
  valide_le       timestamptz
);

CREATE TABLE lignes_achat (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id      uuid NOT NULL REFERENCES documents_achat(id) ON DELETE CASCADE,
  ordre            int NOT NULL DEFAULT 0,
  article_id       uuid NOT NULL REFERENCES articles(id),
  quantite         numeric(12,2) NOT NULL CHECK (quantite > 0),
  prix_unitaire_ht numeric(12,2) NOT NULL CHECK (prix_unitaire_ht >= 0),
  remise_pct       numeric(5,2)  NOT NULL DEFAULT 0,
  taux_tva         numeric(5,2)  NOT NULL DEFAULT 20,
  total_ht         numeric(14,2) NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------- Stock
CREATE TABLE mouvements_stock (
  id              bigserial PRIMARY KEY,
  date            timestamptz NOT NULL DEFAULT now(),
  article_id      uuid NOT NULL REFERENCES articles(id),
  type            text NOT NULL CHECK (type IN ('initial', 'reception', 'livraison', 'ticket', 'avoir', 'ajustement', 'inventaire')),
  quantite        numeric(12,2) NOT NULL CHECK (quantite <> 0),   -- positive = entrée, négative = sortie
  cout_unitaire   numeric(14,4),
  document_vente_id uuid REFERENCES documents_vente(id),
  document_achat_id uuid REFERENCES documents_achat(id),
  motif           text,
  utilisateur_id  uuid REFERENCES utilisateurs(id)
);
CREATE INDEX ix_mvt_article ON mouvements_stock (article_id, date);

CREATE VIEW v_stock AS
SELECT a.id AS article_id, COALESCE(sum(m.quantite), 0)::numeric(12,2) AS quantite
FROM articles a LEFT JOIN mouvements_stock m ON m.article_id = a.id
GROUP BY a.id;

-- ---------------------------------------------------------------- Règlements
CREATE TABLE reglements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sens        text NOT NULL DEFAULT 'client' CHECK (sens IN ('client', 'fournisseur')),
  client_id   uuid REFERENCES clients(id),
  fournisseur_id uuid REFERENCES fournisseurs(id),
  date        date NOT NULL DEFAULT current_date,
  mode        text NOT NULL CHECK (mode IN ('especes', 'cheque', 'lcn', 'virement', 'carte')),
  montant     numeric(14,2) NOT NULL CHECK (montant > 0),
  reference   text,                            -- n° de chèque / LCN / virement
  banque      text,
  echeance    date,                            -- chèque ou LCN
  statut      text NOT NULL DEFAULT 'encaisse' CHECK (statut IN ('en_portefeuille', 'encaisse', 'impaye')),
  notes       text,
  cree_par    uuid REFERENCES utilisateurs(id),
  cree_le     timestamptz NOT NULL DEFAULT now(),
  CHECK ((sens = 'client' AND client_id IS NOT NULL AND fournisseur_id IS NULL)
      OR (sens = 'fournisseur' AND fournisseur_id IS NOT NULL AND client_id IS NULL))
);

CREATE TABLE imputations (
  reglement_id       uuid NOT NULL REFERENCES reglements(id) ON DELETE CASCADE,
  document_vente_id  uuid REFERENCES documents_vente(id),
  document_achat_id  uuid REFERENCES documents_achat(id),
  montant            numeric(14,2) NOT NULL CHECK (montant > 0),
  CHECK ((document_vente_id IS NULL) <> (document_achat_id IS NULL))
);
CREATE INDEX ix_imput_vente ON imputations (document_vente_id);
