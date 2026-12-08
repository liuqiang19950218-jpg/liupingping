"""Actual isolated PG16 transaction/provenance tests; never a default DB."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'infra/scripts'))
from historical_ledger_db import (LedgerSafetyError, audit, connect_target, digest,
                                  import_once, key, load_first_import)


class CanonicalInputTests(unittest.TestCase):
    def test_write_requires_explicit_shared_admin_actor_before_connect(self):
        original = os.environ.get('LEDGER_DATABASE_URL')
        os.environ['LEDGER_DATABASE_URL'] = 'postgresql://unused@127.0.0.1:15437/quarterly_recon_ledger_test_actor'
        try:
            for actor in (None, '', 'REGION_SUZHOU', 'operator'):
                with self.subTest(actor=actor), self.assertRaisesRegex(LedgerSafetyError, 'EXPLICIT_ADMIN_ACTOR_REQUIRED'):
                    connect_target('quarterly_recon_ledger_test_actor', write=True, actor_account_id=actor)
        finally:
            if original is None:
                os.environ.pop('LEDGER_DATABASE_URL', None)
            else:
                os.environ['LEDGER_DATABASE_URL'] = original

    def test_exact_cents_dates_and_negative_zero(self):
        self.assertEqual(key('000123', '20200229', '-0.00'), '000123|20200229|0.00')
        self.assertRaises(LedgerSafetyError, key, 'x', '20200101', '1.001')
        self.assertRaises(ValueError, key, 'x', '20200230', '1.00')

    def test_legacy_eligibility_and_duplicate_input_report(self):
        with tempfile.TemporaryDirectory() as temp:
            p = Path(temp)
            (p/'keys.json').write_text(json.dumps(['000123|20200229|-0.00']*2), encoding='utf-8')
            (p/'lookup.json').write_text(json.dumps({'000123': {'amount': 0, 'dates': ['2020-02-29','2020/02/29']}}), encoding='utf-8')
            a,b,m = load_first_import(p/'keys.json',p/'lookup.json')
            self.assertEqual(a,b)
            self.assertEqual(m['union_count'],1)
            self.assertEqual(m['duplicate_keyset_inputs'],1)
            self.assertEqual(m['ineligible_path_a_dates'],1)


@unittest.skipUnless(os.environ.get('LEDGER_SYNTHETIC_DATABASE'), 'SKIP: explicit isolated PG16 fixture required')
class ActualDatabaseTests(unittest.TestCase):
    def setUp(self):
        self.conn = connect_target(os.environ['LEDGER_SYNTHETIC_DATABASE'],write=True,actor_account_id='ADMIN')
        self.a = {'A|20200101|-12.34','000123|20200229|0.00'}
        self.b = {'B|20200102|15.01','000123|20200229|0.00'}
        self.m = dict(format='canonical-json-v1',anomalies={},path_a_count=2,path_b_count=2,
                      intersection_count=1,a_only_count=1,b_only_count=1,union_count=3,
                      union_sha256=digest(self.a|self.b),path_a_sha256=digest(self.a),path_b_sha256=digest(self.b))

    def tearDown(self):
        self.conn.rollback()
        self.conn.close()

    def test_idempotence_keeps_operator_metadata(self):
        first = import_once(self.conn,self.a,self.b,self.m,'synthetic-v1')
        self.conn.execute("UPDATE recon.ledger_verification_entries SET source_payload='{" + '"operator_review":"preserve"' + "}'::jsonb WHERE source_row_key=%s", ('A|20200101|-12.34',))
        repeated = import_once(self.conn,self.a,self.b,self.m,'synthetic-v1')
        self.assertEqual(first['inserted'],3)
        self.assertEqual(repeated['inserted'],0)
        self.assertEqual(repeated['action'],'ALREADY_IMPORTED_NO_WRITE')
        row = self.conn.execute("SELECT source_payload FROM recon.ledger_verification_entries WHERE source_row_key=%s",('A|20200101|-12.34',)).fetchone()
        self.assertEqual(row['source_payload'],{'operator_review':'preserve'})
        self.assertEqual(audit(self.conn)['status'],'PASS')

    def test_import_audits_dataset_update_and_entries_with_shared_admin_actor(self):
        audit_before = self.conn.execute("SELECT count(*) AS n FROM recon.auth_audit_logs").fetchone()['n']
        imported = import_once(self.conn,self.a,self.b,self.m,'actor-audit')
        dataset_id = imported['dataset_id']
        rows = self.conn.execute("""SELECT action, actor_account_id, details->>'resource' AS resource,
            details->>'resource_id' AS resource_id FROM recon.auth_audit_logs
            WHERE details->>'resource' IN ('ledger_datasets','ledger_verification_entries')
            ORDER BY id""").fetchall()
        self.assertEqual(len(rows),5)  # dataset INSERT + UPDATE and three entry INSERTs
        self.assertTrue(all(row['actor_account_id']=='ADMIN' for row in rows))
        self.assertEqual([(r['action'],r['resource']) for r in rows if r['resource']=='ledger_datasets'],
                         [('BUSINESS_INSERT','ledger_datasets'),('BUSINESS_UPDATE','ledger_datasets')])
        self.assertTrue(all(r['resource_id']==dataset_id for r in rows if r['resource']=='ledger_datasets'))
        self.assertEqual(self.conn.execute("SELECT count(*) AS n FROM recon.ledger_import_source_keys").fetchone()['n'],4)
        self.assertEqual(self.conn.execute("SELECT count(*) AS n FROM recon.ledger_import_batches").fetchone()['n'],1)
        replay = import_once(self.conn,self.a,self.b,self.m,'actor-audit')
        self.assertEqual(replay['action'],'ALREADY_IMPORTED_NO_WRITE')
        self.assertEqual(self.conn.execute("SELECT count(*) AS n FROM recon.auth_audit_logs").fetchone()['n']-audit_before,5)

    def test_missing_actor_fails_and_rollback_clears_business_and_audit(self):
        audit_before = self.conn.execute("SELECT count(*) AS n FROM recon.auth_audit_logs").fetchone()['n']
        self.conn.execute("SELECT set_config('recon.actor_account_id','',true)")
        with self.assertRaisesRegex(Exception, 'Trusted actor|authenticated transaction'):
            import_once(self.conn,self.a,self.b,self.m,'missing-actor')
        self.conn.rollback()
        for table in ('ledger_datasets','ledger_verification_entries','ledger_import_batches',
                      'ledger_import_source_keys'):
            self.assertEqual(self.conn.execute('SELECT count(*) AS n FROM recon.'+table).fetchone()['n'],0)
        self.assertEqual(self.conn.execute("SELECT count(*) AS n FROM recon.auth_audit_logs").fetchone()['n'],audit_before)
        # A transaction-local actor must not survive rollback or connection reuse.
        with self.assertRaisesRegex(Exception, 'Trusted actor|authenticated transaction'):
            self.conn.execute("INSERT INTO recon.ledger_datasets(dataset_type,version,is_active,source_sha256,row_count) VALUES ('HISTORICAL_BASE',1,true,%s,0)",('a'*64,))

    def test_changed_amount_is_detected_without_source_files(self):
        import_once(self.conn,self.a,self.b,self.m,'synthetic-v1')
        self.conn.execute("UPDATE recon.ledger_verification_entries SET invoice_amount=99.99 WHERE source_row_key=%s",('A|20200101|-12.34',))
        report = audit(self.conn)
        self.assertEqual(report['status'],'BLOCKED')
        self.assertEqual(report['batch_audits'][0]['missing_business_keys'],1)
        self.assertEqual(report['batch_audits'][0]['unexpected_business_keys'],1)

    def test_legacy_negative_zero_source_key_is_preserved(self):
        imported = import_once(self.conn,self.a,self.b,self.m,'synthetic-v1')
        self.conn.execute("UPDATE recon.ledger_verification_entries SET source_row_key='000123|20200229|-0.00' WHERE source_row_key='000123|20200229|0.00'")
        report = import_once(self.conn,self.a,self.b,self.m,'attest-existing',imported['dataset_id'])
        self.assertEqual(report['action'],'ATTESTED_EXISTING_COMPLETE_DATA')
        self.assertEqual(report['inserted'],0)
        self.assertEqual(audit(self.conn)['status'],'PASS')
        self.assertEqual(self.conn.execute("SELECT count(*) AS n FROM recon.ledger_verification_entries WHERE source_row_key='000123|20200229|-0.00'").fetchone()['n'],1)

    def test_copy_failure_rolls_back_dataset_entries_and_batch(self):
        self.conn.execute("CREATE FUNCTION recon.fail_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic provenance failure'; END $$")
        self.conn.execute("CREATE TRIGGER fail_fixture BEFORE INSERT ON recon.ledger_import_source_keys FOR EACH ROW EXECUTE FUNCTION recon.fail_fixture()")
        with self.assertRaises(Exception):
            import_once(self.conn,self.a,self.b,self.m,'synthetic-failure')
        self.conn.rollback()
        for table in ['ledger_datasets','ledger_verification_entries','ledger_import_batches','ledger_import_source_keys']:
            self.assertEqual(self.conn.execute('SELECT count(*) AS n FROM recon.'+table).fetchone()['n'],0)

    def test_explicit_missing_repair_only_appends(self):
        dataset = self.conn.execute("INSERT INTO recon.ledger_datasets(dataset_type,version,is_active,source_sha256,row_count) VALUES ('HISTORICAL_BASE',1,true,%s,1) RETURNING id",(self.m['union_sha256'],)).fetchone()['id']
        self.conn.execute("INSERT INTO recon.ledger_verification_entries(dataset_id,source_row_key,invoice_no_raw,invoice_no_normalized,invoice_date_raw,invoice_date,invoice_amount,source_payload) VALUES (%s,'A|20200101|-12.34','A','A','20200101','2020-01-01',-12.34,%s)",(dataset,json.dumps({'operator_review':'keep'})))
        with self.assertRaisesRegex(LedgerSafetyError,'MISSING_ROWS_REQUIRE_EXPLICIT_REPAIR'):
            import_once(self.conn,self.a,self.b,self.m,'repair',str(dataset))
        report = import_once(self.conn,self.a,self.b,self.m,'repair',str(dataset),True)
        self.assertEqual(report['inserted'],2)
        self.assertEqual(self.conn.execute("SELECT source_payload->>'operator_review' AS v FROM recon.ledger_verification_entries WHERE invoice_no_normalized='A'").fetchone()['v'],'keep')

    def test_no_overwrite_or_version_collision(self):
        import_once(self.conn,self.a,self.b,self.m,'same-version')
        changed = {**self.m,'union_sha256':'0'*64}
        with self.assertRaisesRegex(LedgerSafetyError,'IMPORT_VERSION_COLLISION'):
            import_once(self.conn,self.a,self.b,changed,'same-version')
        self.conn.execute("UPDATE recon.ledger_verification_entries SET invoice_amount=999 WHERE invoice_no_normalized='A'")
        with self.assertRaisesRegex(LedgerSafetyError,'EXISTING_DATA_CONFLICT_NO_OVERWRITE'):
            dataset = self.conn.execute("SELECT id::text FROM recon.ledger_datasets").fetchone()['id']
            import_once(self.conn,self.a,self.b,self.m,'new-version',dataset,True)

    def test_public_target_write_rejected_before_connect(self):
        original = os.environ['LEDGER_DATABASE_URL']
        try:
            os.environ['LEDGER_DATABASE_URL']='postgresql://unused:unused@192.0.2.1:5432/formal'
            with self.assertRaisesRegex(LedgerSafetyError,'ISOLATED_LOOPBACK'):
                connect_target('formal',write=True)
        finally:
            os.environ['LEDGER_DATABASE_URL']=original


if __name__ == '__main__':
    unittest.main(verbosity=2)
