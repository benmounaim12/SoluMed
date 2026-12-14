-- Banque et caisse : comptes, opérations (automatiques depuis les règlements, ou saisies : frais, agios, apports…),
-- virements entre comptes, rapprochement avec le relevé.
CREATE TABLE comptes_bancaires (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL DEFAULT 'banque' CHECK (type IN ('banque', 'caisse')),
  nom text NOT NULL,
  banque text, agence text,
  rib text CHECK (rib IS NULL OR rib ~ '^[0-9]{24}$'),
  solde_initial numeric(14,2) NOT NULL DEFAULT 0,
  date_solde_initial date NOT NULL DEFAULT current_date,
  principal boolean NOT NULL DEFAULT false,
  actif boolean NOT NULL DEFAULT true,
  cree_le timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_compte_principal ON comptes_bancaires ((true)) WHERE principal;

CREATE TABLE operations_bancaires (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  compte_id uuid NOT NULL REFERENCES comptes_bancaires(id),
  date_operation date NOT NULL,
  date_valeur date,
  sens text NOT NULL CHECK (sens IN ('credit', 'debit')),
  montant numeric(14,2) NOT NULL CHECK (montant > 0),
  nature text NOT NULL CHECK (nature IN ('encaissement_client', 'reglement_fournisseur', 'impaye', 'versement_especes', 'frais_bancaires', 'agios', 'virement_interne',
                                         'apport', 'emprunt', 'remboursement_emprunt', 'impots', 'cnss', 'salaires', 'loyer', 'autre_entree', 'autre_sortie')),
  libelle text NOT NULL,
  mode text, reference text, tiers text,
  client_id uuid REFERENCES clients(id),
  fournisseur_id uuid REFERENCES fournisseurs(id),
  reglement_id uuid REFERENCES reglements(id) ON DELETE SET NULL,
  virement_id uuid,
  rapproche boolean NOT NULL DEFAULT false,
  rapproche_le date,
  releve text,
  annulee boolean NOT NULL DEFAULT false,
  cree_par uuid REFERENCES utilisateurs(id),
  cree_le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_op_compte ON operations_bancaires (compte_id, date_operation);
CREATE INDEX ix_op_reglement ON operations_bancaires (reglement_id);
ALTER TABLE reglements ADD COLUMN compte_id uuid REFERENCES comptes_bancaires(id);

INSERT INTO permissions (module, action) SELECT 'banque', a FROM unnest(ARRAY['voir', 'creer', 'modifier', 'valider', 'supprimer', 'exporter']) a ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE p.module = 'banque' AND (r.code = 'gerant' OR (r.code = 'comptable' AND p.action IN ('voir', 'creer', 'modifier', 'valider', 'exporter')))
ON CONFLICT DO NOTHING;
