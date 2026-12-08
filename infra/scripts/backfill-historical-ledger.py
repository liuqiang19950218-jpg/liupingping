#!/usr/bin/env python3
"""Database-first inventory; explicit isolated one-time import or attestation."""
import argparse
import json
import re
import sys
from historical_ledger_db import LedgerSafetyError, audit, connect_target, import_once, load_first_import


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expect-database", required=True)
    parser.add_argument("--database-url-env", default="LEDGER_DATABASE_URL")
    parser.add_argument("--first-import", action="store_true")
    parser.add_argument("--approved-isolated-write", action="store_true")
    parser.add_argument("--actor-account-id", help="required shared ADMIN account for isolated writes")
    parser.add_argument("--keys-file")
    parser.add_argument("--lookup-file")
    parser.add_argument("--expected-union-sha256")
    parser.add_argument("--import-version")
    parser.add_argument("--dataset-id")
    parser.add_argument("--repair-missing", action="store_true")
    args = parser.parse_args()
    if args.first_import:
        if not args.approved_isolated_write or not all([args.keys_file,args.lookup_file,args.expected_union_sha256,args.import_version]):
            raise LedgerSafetyError("EXPLICIT_SOURCE_DIGEST_VERSION_AND_APPROVAL_REQUIRED")
        if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,100}",args.import_version):
            raise LedgerSafetyError("INVALID_IMPORT_VERSION")
        a,b,manifest = load_first_import(args.keys_file,args.lookup_file)
        if manifest["union_sha256"] != args.expected_union_sha256:
            raise LedgerSafetyError("EXPECTED_SOURCE_DIGEST_MISMATCH")
        if args.actor_account_id != "ADMIN":
            raise LedgerSafetyError("EXPLICIT_ADMIN_ACTOR_REQUIRED")
    elif any([args.keys_file,args.lookup_file,args.approved_isolated_write,args.repair_missing,args.dataset_id,args.import_version,args.expected_union_sha256]):
        raise LedgerSafetyError("IMPORT_OPTIONS_REQUIRE_FIRST_IMPORT")
    elif args.actor_account_id is not None:
        raise LedgerSafetyError("ACTOR_REQUIRES_FIRST_IMPORT")
    conn = connect_target(args.expect_database,args.first_import,args.database_url_env,
                          actor_account_id=args.actor_account_id)
    try:
        result = import_once(conn,a,b,manifest,args.import_version,args.dataset_id,args.repair_missing) if args.first_import else audit(conn)
        if args.first_import:
            conn.commit()
        else:
            conn.rollback()
        print(json.dumps(result,ensure_ascii=False,default=str))
        return 0 if result["status"] == "PASS" else 2
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except LedgerSafetyError as exc:
        print(json.dumps({"status":"BLOCKED","reason":str(exc)}))
        sys.exit(2)
    except Exception as exc:
        print(json.dumps({"status":"FAIL","reason":type(exc).__name__}))
        sys.exit(1)
