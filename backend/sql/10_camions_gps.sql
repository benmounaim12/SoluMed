-- Camions : identifiant du boîtier GPS (Allo GPS) et kilométrage relevé, pour l'import et le rapprochement avec le suivi GPS
ALTER TABLE camions ADD COLUMN gps_id text;
ALTER TABLE camions ADD COLUMN compteur_km numeric(12,2) CHECK (compteur_km >= 0);
CREATE UNIQUE INDEX uq_camion_gps ON camions (gps_id) WHERE gps_id IS NOT NULL;
-- Une immatriculation ne peut correspondre qu'à un camion (comparaison sans espaces ni tirets, en majuscules) ;
-- l'index n'est posé que si la base n'a pas déjà de doublons (sinon le démarrage ne doit pas échouer)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM camions GROUP BY upper(regexp_replace(immatriculation, '[^A-Za-z0-9]', '', 'g')) HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX uq_camion_immat ON camions (upper(regexp_replace(immatriculation, '[^A-Za-z0-9]', '', 'g')));
  END IF;
END $$;
