-- Chauffeurs : salaire fixe mensuel, en plus de la prime par voyage livré
ALTER TABLE chauffeurs ADD COLUMN salaire_fixe numeric(10,2) NOT NULL DEFAULT 0 CHECK (salaire_fixe >= 0);

-- Pièce d'identité du chauffeur (CIN ou permis), recto et verso, en photo : conservée dans la base, sauvegardée avec elle
CREATE TABLE chauffeur_pieces (
  chauffeur_id uuid NOT NULL REFERENCES chauffeurs(id) ON DELETE CASCADE,
  face         text NOT NULL CHECK (face IN ('recto', 'verso')),
  data         bytea NOT NULL,
  type         text NOT NULL CHECK (type IN ('image/jpeg', 'image/png', 'image/webp')),
  maj          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chauffeur_id, face)
);
