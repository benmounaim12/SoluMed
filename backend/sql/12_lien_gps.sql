-- Accès GPS par véhicule : lien de suivi partagé par la plateforme GPS (facultatif) ; boîtier GPS des engins
ALTER TABLE camions ADD COLUMN lien_gps text CHECK (lien_gps IS NULL OR lien_gps ~ '^https://');
ALTER TABLE engins ADD COLUMN lien_gps text CHECK (lien_gps IS NULL OR lien_gps ~ '^https://');
ALTER TABLE engins ADD COLUMN gps_id text;
