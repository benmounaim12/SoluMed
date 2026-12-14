-- ============================================================================
-- Lots 2 à 4 : ventes, comptoir (sessions de caisse), règlements, achats, inventaire
-- ============================================================================

-- Sessions de caisse du comptoir : un ticket appartient à la session ouverte.
CREATE TABLE caisse_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ouverte_le      timestamptz NOT NULL DEFAULT now(),
  ouverte_par     uuid NOT NULL REFERENCES utilisateurs(id),
  fond_initial    numeric(14,2) NOT NULL DEFAULT 0 CHECK (fond_initial >= 0),
  fermee_le       timestamptz,
  fermee_par      uuid REFERENCES utilisateurs(id),
  especes_comptees numeric(14,2),
  especes_attendues numeric(14,2),
  notes           text
);
-- une seule caisse ouverte à la fois (un seul dépôt)
CREATE UNIQUE INDEX uq_caisse_ouverte ON caisse_sessions ((true)) WHERE fermee_le IS NULL;

ALTER TABLE documents_vente
  ADD COLUMN session_id   uuid REFERENCES caisse_sessions(id),
  ADD COLUMN montant_recu numeric(14,2),
  ADD COLUMN retour_stock boolean NOT NULL DEFAULT true,   -- avoir : les articles reviennent en stock
  ADD COLUMN motif        text;                            -- avoir : motif ; annulation : raison

-- Reste à payer d'une facture client : TTC − avoirs validés sur cette facture − règlements imputés (hors impayés)
CREATE VIEW v_factures_vente AS
SELECT d.id, d.client_id, d.numero, d.date, d.echeance, d.total_ttc,
  COALESCE((SELECT sum(a.total_ttc) FROM documents_vente a WHERE a.type = 'avoir' AND a.statut = 'valide' AND a.document_origine_id = d.id), 0) AS avoirs,
  COALESCE((SELECT sum(i.montant) FROM imputations i JOIN reglements r ON r.id = i.reglement_id
            WHERE i.document_vente_id = d.id AND r.statut <> 'impaye'), 0) AS regle
FROM documents_vente d
WHERE d.type = 'facture' AND d.statut = 'valide';

CREATE VIEW v_factures_achat AS
SELECT d.id, d.fournisseur_id, d.numero, d.numero_fournisseur, d.date, d.echeance, d.total_ttc,
  COALESCE((SELECT sum(i.montant) FROM imputations i JOIN reglements r ON r.id = i.reglement_id
            WHERE i.document_achat_id = d.id AND r.statut <> 'impaye'), 0) AS regle
FROM documents_achat d
WHERE d.type = 'facture_fournisseur' AND d.statut = 'valide';

CREATE INDEX ix_imput_achat ON imputations (document_achat_id);
CREATE INDEX ix_reglements_client ON reglements (client_id);
CREATE INDEX ix_reglements_fournisseur ON reglements (fournisseur_id);
CREATE INDEX ix_mvt_doc_vente ON mouvements_stock (document_vente_id);

-- Préfixe des factures fournisseurs (numéro interne d'enregistrement)
CREATE OR REPLACE FUNCTION prochain_numero(p_type text, p_date date) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  a int := extract(year FROM p_date)::int;
  n int;
  prefixe text := CASE p_type WHEN 'devis' THEN 'DV' WHEN 'commande' THEN 'BC' WHEN 'bl' THEN 'BL'
                    WHEN 'facture' THEN 'FA' WHEN 'avoir' THEN 'AV' WHEN 'ticket' THEN 'TK'
                    WHEN 'commande_fournisseur' THEN 'CF' WHEN 'reception' THEN 'BR' WHEN 'facture_fournisseur' THEN 'FF' ELSE upper(p_type) END;
BEGIN
  INSERT INTO sequences_documents (type, annee, dernier) VALUES (p_type, a, 1)
  ON CONFLICT (type, annee) DO UPDATE SET dernier = sequences_documents.dernier + 1
  RETURNING dernier INTO n;
  RETURN prefixe || '-' || a || '-' || lpad(n::text, 5, '0');
END $$;

CREATE TABLE documents_achat_liens (
  source_id uuid NOT NULL REFERENCES documents_achat(id) ON DELETE CASCADE,
  cible_id  uuid NOT NULL REFERENCES documents_achat(id) ON DELETE CASCADE,
  PRIMARY KEY (source_id, cible_id),
  CHECK (source_id <> cible_id)
);
ALTER TABLE lignes_achat ADD COLUMN cout_revient numeric(14,4);   -- prix net + quote-part des frais d'approche
