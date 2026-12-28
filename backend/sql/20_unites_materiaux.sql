-- Matériaux : d'autres unités que le m³ et la tonne (sac, big bag, kg, unité, litre, m², mètre linéaire)
-- Un voyage (ou un tarif client) peut alors être facturé « à l'unité du matériau » : mode 'unite'.
ALTER TABLE materiaux DROP CONSTRAINT IF EXISTS materiaux_unite_check;
ALTER TABLE materiaux ADD CONSTRAINT materiaux_unite_check CHECK (unite IN ('m3', 'tonne', 'kg', 'sac', 'big_bag', 'unite', 'litre', 'm2', 'ml'));
ALTER TABLE voyages DROP CONSTRAINT IF EXISTS voyages_mode_check;
ALTER TABLE voyages ADD CONSTRAINT voyages_mode_check CHECK (mode IN ('voyage', 'm3', 'tonne', 'unite'));
ALTER TABLE tarifs_voyage DROP CONSTRAINT IF EXISTS tarifs_voyage_mode_check;
ALTER TABLE tarifs_voyage ADD CONSTRAINT tarifs_voyage_mode_check CHECK (mode IN ('voyage', 'm3', 'tonne', 'unite'));
