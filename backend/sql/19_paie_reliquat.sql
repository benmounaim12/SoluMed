-- Paie des chauffeurs : le reliquat des fonds de route encore chez le chauffeur peut être retenu sur sa paie du mois
-- (il garde l'argent, compté comme versé ; ses fonds de route sont soldés d'autant)
ALTER TABLE fonds_chauffeur_depenses ADD COLUMN paie_mois date CHECK (paie_mois IS NULL OR extract(day FROM paie_mois) = 1);
CREATE INDEX ix_fonds_dep_paie ON fonds_chauffeur_depenses (chauffeur_id, paie_mois) WHERE paie_mois IS NOT NULL;
