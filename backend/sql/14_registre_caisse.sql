-- Registre de caisse : journal libre des recettes et dépenses (comme dans la gestion du groupe),
-- avec catégories réglables, solde d'ouverture, solde courant et visa (validation) des opérations.
CREATE TABLE caisse_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  libelle text NOT NULL,
  sens text NOT NULL CHECK (sens IN ('recette', 'depense')),
  ordre int NOT NULL DEFAULT 0,
  actif boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX uq_caisse_categorie ON caisse_categories (sens, lower(libelle));
INSERT INTO caisse_categories (sens, libelle, ordre) SELECT 'recette', l, n FROM unnest(ARRAY['Encaissement client', 'Livraison payée au comptant', 'Location payée au comptant',
  'Alimentation de la caisse (retrait banque)', 'Apport des associés', 'Autre recette']) WITH ORDINALITY AS t(l, n);
INSERT INTO caisse_categories (sens, libelle, ordre) SELECT 'depense', l, n FROM unnest(ARRAY['Achat carrière (tout-venant)', 'Carburant', 'Péage et autoroute', 'Salaires et avances chauffeurs',
  'Entretien et réparations des engins', 'Pièces de rechange', 'Achat fournisseur', 'Repas', 'Fournitures de bureau', 'Téléphone et internet', 'Impôts, taxes et timbres', 'Versement en banque', 'Frais divers', 'Autre dépense']) WITH ORDINALITY AS t(l, n);

-- Solde de départ du registre (une seule ligne)
CREATE TABLE caisse_ouverture (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  solde numeric(14,2) NOT NULL DEFAULT 0,
  date_ouverture date NOT NULL DEFAULT current_date
);
INSERT INTO caisse_ouverture (id) VALUES (1);

CREATE TABLE caisse_ecritures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date_ecriture date NOT NULL,
  libelle text NOT NULL,
  sens text NOT NULL CHECK (sens IN ('recette', 'depense')),
  montant numeric(14,2) NOT NULL CHECK (montant > 0),
  mode text NOT NULL DEFAULT 'especes' CHECK (mode IN ('especes', 'cheque', 'virement', 'effet')),
  reference text,
  categorie_id uuid REFERENCES caisse_categories(id),
  tiers text,
  remarque text,
  cree_par uuid REFERENCES utilisateurs(id),
  cree_le timestamptz NOT NULL DEFAULT now(),
  modifie_par uuid REFERENCES utilisateurs(id),
  modifie_le timestamptz,
  valide_par uuid REFERENCES utilisateurs(id),
  valide_le timestamptz
);
CREATE INDEX ix_caisse_date ON caisse_ecritures (date_ecriture, cree_le);

INSERT INTO permissions (module, action) SELECT 'caisse', a FROM unnest(ARRAY['voir', 'creer', 'modifier', 'valider', 'supprimer', 'exporter']) a ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE p.module = 'caisse' AND (r.code = 'gerant' OR (r.code = 'comptable' AND p.action IN ('voir', 'creer', 'modifier', 'exporter'))
  OR (r.code = 'caissier' AND p.action IN ('voir', 'creer')))
ON CONFLICT DO NOTHING;
