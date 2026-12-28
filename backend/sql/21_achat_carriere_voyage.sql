-- Voyage = achat à la carrière puis livraison au client.
-- Le montant réellement payé à la carrière se saisit sur le BL (il remplace le coût estimé prix d'achat × quantité),
-- avec qui l'a payé : le chauffeur (déduit de ses fonds de route), la caisse (dépense au registre), ou à crédit (facture de la carrière).
ALTER TABLE voyages ADD COLUMN cout_saisi BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE voyages ADD COLUMN achat_paye_par TEXT CHECK (achat_paye_par IN ('chauffeur', 'caisse', 'credit'));
-- Paiement de l'achat créé et tenu à jour depuis le BL
ALTER TABLE fonds_chauffeur_depenses ADD COLUMN voyage_id uuid UNIQUE REFERENCES voyages(id) ON DELETE CASCADE;
ALTER TABLE caisse_ecritures ADD COLUMN voyage_id uuid UNIQUE REFERENCES voyages(id) ON DELETE SET NULL;
