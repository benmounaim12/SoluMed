-- Registre de caisse :
-- 1. Une dépense peut être rattachée à un fournisseur (liste) et à un matériau (quantité achetée).
-- 2. Fonds remis aux chauffeurs (argent de route) : la caisse remet une somme au chauffeur ; il paie lui-même
--    la carrière, le gasoil, le péage… ; ses dépenses justifiées sont saisies à son retour et déduites de ce qu'il a en main ;
--    le reliquat reste chez lui pour le voyage suivant, ou il le rend à la caisse.

ALTER TABLE caisse_ecritures ADD COLUMN fournisseur_id uuid REFERENCES fournisseurs(id) ON DELETE SET NULL;
ALTER TABLE caisse_ecritures ADD COLUMN materiau_id uuid REFERENCES materiaux(id) ON DELETE SET NULL;
ALTER TABLE caisse_ecritures ADD COLUMN quantite numeric(10,2) CHECK (quantite IS NULL OR quantite > 0);
-- Remise de fonds (dépense de caisse) ou reliquat rendu (recette de caisse) d'un chauffeur
ALTER TABLE caisse_ecritures ADD COLUMN fonds_chauffeur_id uuid REFERENCES chauffeurs(id);
ALTER TABLE caisse_ecritures ADD CONSTRAINT chk_caisse_fonds_ou_paie CHECK (fonds_chauffeur_id IS NULL OR chauffeur_id IS NULL);
CREATE INDEX ix_caisse_fonds_chauffeur ON caisse_ecritures (fonds_chauffeur_id) WHERE fonds_chauffeur_id IS NOT NULL;
CREATE INDEX ix_caisse_fournisseur ON caisse_ecritures (fournisseur_id) WHERE fournisseur_id IS NOT NULL;

-- Dépenses payées par le chauffeur avec les fonds remis (bon de la carrière, ticket de gasoil, péage…)
CREATE TABLE fonds_chauffeur_depenses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chauffeur_id   uuid NOT NULL REFERENCES chauffeurs(id),
  date_depense   date NOT NULL,
  libelle        text NOT NULL,
  montant        numeric(14,2) NOT NULL CHECK (montant > 0),
  categorie_id   uuid REFERENCES caisse_categories(id),
  fournisseur_id uuid REFERENCES fournisseurs(id) ON DELETE SET NULL,
  materiau_id    uuid REFERENCES materiaux(id) ON DELETE SET NULL,
  quantite       numeric(10,2) CHECK (quantite IS NULL OR quantite > 0),
  camion_id      uuid REFERENCES camions(id) ON DELETE SET NULL,
  engin_id       uuid REFERENCES engins(id) ON DELETE SET NULL,
  reference      text,                          -- n° du bon de la carrière, du ticket…
  remarque       text,
  cree_par       uuid REFERENCES utilisateurs(id),
  cree_le        timestamptz NOT NULL DEFAULT now(),
  modifie_par    uuid REFERENCES utilisateurs(id),
  modifie_le     timestamptz
);
CREATE INDEX ix_fonds_dep_chauffeur ON fonds_chauffeur_depenses (chauffeur_id, date_depense);

INSERT INTO caisse_categories (sens, libelle, ordre)
SELECT 'depense', 'Fonds remis aux chauffeurs (route)', 0 WHERE NOT EXISTS (SELECT 1 FROM caisse_categories WHERE sens = 'depense' AND lower(libelle) = lower('Fonds remis aux chauffeurs (route)'));
INSERT INTO caisse_categories (sens, libelle, ordre)
SELECT 'recette', 'Reliquat rendu par un chauffeur', 0 WHERE NOT EXISTS (SELECT 1 FROM caisse_categories WHERE sens = 'recette' AND lower(libelle) = lower('Reliquat rendu par un chauffeur'));
