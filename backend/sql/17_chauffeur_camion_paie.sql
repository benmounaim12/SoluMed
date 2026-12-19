-- Le téléphone professionnel appartient au camion (il reste au camion si le chauffeur part) ;
-- un chauffeur conduit un seul camion ; suivi de la paie des chauffeurs (versements saisis au registre de caisse).
ALTER TABLE camions ADD COLUMN telephone text;
UPDATE camions c SET telephone = ch.telephone FROM chauffeurs ch WHERE ch.id = c.chauffeur_id AND c.telephone IS NULL AND ch.telephone IS NOT NULL;
-- Le numéro repris par le camion n'est plus le numéro personnel du chauffeur
UPDATE chauffeurs ch SET telephone = NULL FROM camions c WHERE c.chauffeur_id = ch.id AND c.telephone = ch.telephone;

-- Un chauffeur = un camion : s'il était noté sur plusieurs camions, on ne garde que le plus récent (actif d'abord)
UPDATE camions SET chauffeur_id = NULL WHERE id IN (
  SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY chauffeur_id ORDER BY actif DESC, cree_le DESC) AS rn FROM camions WHERE chauffeur_id IS NOT NULL) x WHERE rn > 1);
CREATE UNIQUE INDEX uq_camion_chauffeur ON camions (chauffeur_id) WHERE chauffeur_id IS NOT NULL;

-- Versements aux chauffeurs (avances, salaire) : une dépense de caisse rattachée au chauffeur et au mois de paie
ALTER TABLE caisse_ecritures ADD COLUMN chauffeur_id uuid REFERENCES chauffeurs(id) ON DELETE SET NULL;
ALTER TABLE caisse_ecritures ADD COLUMN paie_mois date CHECK (paie_mois IS NULL OR extract(day FROM paie_mois) = 1);
ALTER TABLE caisse_ecritures ADD CONSTRAINT chk_caisse_paie_chauffeur CHECK ((chauffeur_id IS NULL) = (paie_mois IS NULL) AND (chauffeur_id IS NULL OR sens = 'depense'));
CREATE INDEX ix_caisse_chauffeur ON caisse_ecritures (chauffeur_id, paie_mois) WHERE chauffeur_id IS NOT NULL;
