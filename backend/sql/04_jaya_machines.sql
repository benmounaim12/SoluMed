-- Raison sociale par défaut : JAYA Machines (ne touche pas à un nom déjà saisi dans Paramètres).
ALTER TABLE parametres_societe ALTER COLUMN raison_sociale SET DEFAULT 'JAYA Machines';
UPDATE parametres_societe SET raison_sociale = 'JAYA Machines' WHERE id = 1 AND raison_sociale = 'Ma société';
