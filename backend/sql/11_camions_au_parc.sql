-- Les camions de la société sont aussi loués : chaque camion suivi par GPS est ajouté au parc d'engins (catégorie « Camion benne »),
-- relié à sa fiche camion pour éviter les doublons. Les voyages continuent d'utiliser la fiche camion.
ALTER TABLE engins ADD COLUMN camion_id uuid UNIQUE REFERENCES camions(id) ON DELETE SET NULL;

INSERT INTO engins (code, designation, categorie, marque, modele, immatriculation, camion_id)
SELECT c.code, trim('Camion benne ' || COALESCE(c.marque, '')), 'Camion benne',
       NULLIF(split_part(COALESCE(c.marque, ''), ' ', 1), ''), NULLIF(trim(substr(COALESCE(c.marque, ''), length(split_part(COALESCE(c.marque, ''), ' ', 1)) + 1)), ''),
       c.immatriculation, c.id
FROM camions c
WHERE c.actif AND c.sous_traitant IS NULL AND c.gps_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM engins e WHERE lower(e.code) = lower(c.code))
  AND NOT EXISTS (SELECT 1 FROM engins e WHERE e.immatriculation IS NOT NULL
        AND upper(regexp_replace(e.immatriculation, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(c.immatriculation, '[^A-Za-z0-9]', '', 'g')));
