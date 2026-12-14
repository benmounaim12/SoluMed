-- Identité Solution Med : remplace la raison sociale et l'activité héritées de JAYA Machines
-- (ne touche pas à un nom ou une activité déjà personnalisés dans Paramètres).
ALTER TABLE parametres_societe ALTER COLUMN raison_sociale SET DEFAULT 'Solution Med';
ALTER TABLE parametres_societe ALTER COLUMN activite SET DEFAULT 'Location d''engins BTP et livraison de tout-venant';
UPDATE parametres_societe SET raison_sociale = 'Solution Med'
 WHERE id = 1 AND raison_sociale IN ('JAYA Machines', 'JAYA MACHINES', 'Ma société');
UPDATE parametres_societe SET activite = 'Location d''engins BTP et livraison de tout-venant'
 WHERE id = 1 AND (activite IS NULL OR activite IN ('Vente de pièces de rechange auto et engins', 'Pièces de rechange engins et poids lourds'));
