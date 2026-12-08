-- R4.4: SOURCE ONLY. Do not execute without separately authorized DB rollout.
-- Keep historical identity/FK/audit references; retire only effective login state.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('r44_yancheng_account'));
SELECT set_config('recon.actor_account_id','ADMIN',true);

ALTER TABLE recon.auth_accounts DROP CONSTRAINT IF EXISTS auth_accounts_account_id_check;
ALTER TABLE recon.auth_accounts ADD CONSTRAINT auth_accounts_account_id_check CHECK (
  account_id IN ('REGION_ANHUI','REGION_YANCHENG','REGION_NANJING','REGION_NANTONG',
    'REGION_SUZHOU','REGION_WUXI','REGION_BLOOD_STATION','REGION_LIANYUNGANG',
    'REGION_SUQIAN','REGION_HUAIAN','REGION_YANGZHOU','REGION_CHANGZHOU',
    'REGION_ZHENJIANG','REGION_TAIZHOU','REGION_XUZHOU','ADMIN')
);
UPDATE recon.auth_accounts SET active=false,password_hash=NULL,updated_at=clock_timestamp()
WHERE account_id='REGION_ANHUI' AND (active OR password_hash IS NOT NULL);
UPDATE recon.auth_sessions SET revoked_at=clock_timestamp(),revoked_reason='account_retired_r44'
WHERE account_id='REGION_ANHUI' AND revoked_at IS NULL;
ALTER TABLE recon.auth_accounts DROP CONSTRAINT IF EXISTS auth_accounts_anhui_retired_check;
ALTER TABLE recon.auth_accounts ADD CONSTRAINT auth_accounts_anhui_retired_check
CHECK (account_id <> 'REGION_ANHUI' OR (active=false AND password_hash IS NULL));

INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name)
VALUES ('REGION_YANCHENG','盐城','REGION_ACCOUNT','盐城')
ON CONFLICT (account_id) DO NOTHING;
-- Password remains NULL until the existing initializer is run with the approved
-- initial password via stdin. Never reset an initialized password on re-run.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM recon.auth_accounts WHERE account_id='REGION_YANCHENG'
    AND account_name='盐城' AND account_type='REGION_ACCOUNT' AND region_name='盐城' AND active)
  THEN RAISE EXCEPTION 'Yancheng identity conflicts with expected configuration'; END IF;
END $$;
INSERT INTO recon.schema_migrations(version) VALUES ('015_r44_yancheng_account')
ON CONFLICT(version) DO NOTHING;
COMMIT;
