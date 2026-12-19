-- Registre de caisse : une recette ou une charge peut être associée à un engin du parc ou à un camion de voyages,
-- pour suivre ce que chaque engin coûte et rapporte.
ALTER TABLE caisse_ecritures ADD COLUMN engin_id uuid REFERENCES engins(id) ON DELETE SET NULL;
ALTER TABLE caisse_ecritures ADD COLUMN camion_id uuid REFERENCES camions(id) ON DELETE SET NULL;
ALTER TABLE caisse_ecritures ADD CONSTRAINT chk_caisse_un_vehicule CHECK (engin_id IS NULL OR camion_id IS NULL);
CREATE INDEX ix_caisse_engin ON caisse_ecritures (engin_id) WHERE engin_id IS NOT NULL;
CREATE INDEX ix_caisse_camion ON caisse_ecritures (camion_id) WHERE camion_id IS NOT NULL;
