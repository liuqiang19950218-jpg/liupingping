-- 010: V3 independent account, server-side session and authorization foundation.
-- Additive and idempotent.  It never deletes historical IAM/provenance data.
BEGIN;

CREATE TABLE IF NOT EXISTS recon.auth_accounts (
  account_id text PRIMARY KEY CHECK (account_id IN (
    'REGION_ANHUI','REGION_NANJING','REGION_NANTONG','REGION_SUZHOU','REGION_WUXI','REGION_BLOOD_STATION','REGION_LIANYUNGANG','REGION_SUQIAN','REGION_HUAIAN','REGION_YANGZHOU','REGION_CHANGZHOU','REGION_ZHENJIANG','REGION_TAIZHOU','REGION_XUZHOU','ADMIN'
  )),
  account_name text NOT NULL UNIQUE,
  account_type text NOT NULL CHECK (account_type IN ('REGION_ACCOUNT','ADMIN_ACCOUNT')),
  region_name text,
  password_hash text,
  active boolean NOT NULL DEFAULT true,
  session_limit smallint NOT NULL DEFAULT 7 CHECK (session_limit BETWEEN 5 AND 7),
  password_changed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((account_type='ADMIN_ACCOUNT' AND account_id='ADMIN' AND region_name IS NULL) OR (account_type='REGION_ACCOUNT' AND region_name IS NOT NULL))
);

INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name)
VALUES
 ('REGION_ANHUI','安徽','REGION_ACCOUNT','安徽'),('REGION_NANJING','南京','REGION_ACCOUNT','南京'),('REGION_NANTONG','南通','REGION_ACCOUNT','南通'),('REGION_SUZHOU','苏州','REGION_ACCOUNT','苏州'),('REGION_WUXI','无锡','REGION_ACCOUNT','无锡'),('REGION_BLOOD_STATION','血站','REGION_ACCOUNT','血站'),('REGION_LIANYUNGANG','连云港','REGION_ACCOUNT','连云港'),('REGION_SUQIAN','宿迁','REGION_ACCOUNT','宿迁'),('REGION_HUAIAN','淮安','REGION_ACCOUNT','淮安'),('REGION_YANGZHOU','扬州','REGION_ACCOUNT','扬州'),('REGION_CHANGZHOU','常州','REGION_ACCOUNT','常州'),('REGION_ZHENJIANG','镇江','REGION_ACCOUNT','镇江'),('REGION_TAIZHOU','泰州','REGION_ACCOUNT','泰州'),('REGION_XUZHOU','徐州','REGION_ACCOUNT','徐州'),('ADMIN','管理员','ADMIN_ACCOUNT',NULL)
ON CONFLICT (account_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS recon.auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES recon.auth_accounts(account_id),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text,
  ip_address inet,
  user_agent text
);
CREATE INDEX IF NOT EXISTS auth_sessions_active_idx ON recon.auth_sessions(account_id,expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS recon.auth_login_attempts (
  id bigserial PRIMARY KEY,
  account_id text NOT NULL,
  ip_address inet,
  succeeded boolean NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_login_attempts_rate_idx ON recon.auth_login_attempts(account_id,attempted_at DESC) WHERE succeeded=false;

CREATE TABLE IF NOT EXISTS recon.auth_audit_logs (
  id bigserial PRIMARY KEY,
  actor_account_id text REFERENCES recon.auth_accounts(account_id),
  action text NOT NULL,
  target_account_id text REFERENCES recon.auth_accounts(account_id),
  target_session_id uuid,
  result text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

-- Carry V2 provenance safely forward whether 009 was applied previously or not.
ALTER TABLE recon.difference_items ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'historical_unknown', ADD COLUMN IF NOT EXISTS created_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS deleted_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_reason text;
ALTER TABLE recon.followup_items ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'historical_unknown', ADD COLUMN IF NOT EXISTS created_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS deleted_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_reason text;
ALTER TABLE recon.material_status ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'historical_unknown', ADD COLUMN IF NOT EXISTS created_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS deleted_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_reason text;

ALTER TABLE recon.difference_items DROP CONSTRAINT IF EXISTS difference_items_data_source_check;
ALTER TABLE recon.followup_items DROP CONSTRAINT IF EXISTS followup_items_data_source_check;
ALTER TABLE recon.material_status DROP CONSTRAINT IF EXISTS material_status_data_source_check;
ALTER TABLE recon.difference_items ADD CONSTRAINT difference_items_data_source_check CHECK(data_source IN ('region_account_manual','admin_manual','administrator_manual','administrator_upload','system_import','employee_manual','historical_unknown'));
ALTER TABLE recon.followup_items ADD CONSTRAINT followup_items_data_source_check CHECK(data_source IN ('region_account_manual','admin_manual','administrator_manual','administrator_upload','system_import','employee_manual','historical_unknown'));
ALTER TABLE recon.material_status ADD CONSTRAINT material_status_data_source_check CHECK(data_source IN ('region_account_manual','admin_manual','administrator_manual','administrator_upload','system_import','employee_manual','historical_unknown'));

ALTER TABLE recon.audit_logs ADD COLUMN IF NOT EXISTS actor_account_id text, ADD COLUMN IF NOT EXISTS deleted_by_account_id text, ADD COLUMN IF NOT EXISTS region_name text, ADD COLUMN IF NOT EXISTS operation_result text, ADD COLUMN IF NOT EXISTS data_source text;
CREATE INDEX IF NOT EXISTS difference_items_active_v3_idx ON recon.difference_items(reconciliation_id,created_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS followup_items_active_v3_idx ON recon.followup_items(reconciliation_id,created_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS material_status_active_v3_idx ON recon.material_status(quarter_id,reconciliation_id) WHERE deleted_at IS NULL;

INSERT INTO recon.schema_migrations(version) VALUES ('010_independent_account_authorization') ON CONFLICT(version) DO NOTHING;
COMMIT;
