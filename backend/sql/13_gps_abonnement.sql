-- Suivi des boîtiers GPS : dernier signal reçu, date d'installation et fin d'abonnement (liste des boîtiers Allo GPS)
ALTER TABLE camions ADD COLUMN gps_dernier_signal timestamp;
ALTER TABLE camions ADD COLUMN gps_installe_le date;
ALTER TABLE camions ADD COLUMN gps_expire_le date;
