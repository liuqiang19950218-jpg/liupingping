#!/usr/bin/env python3
"""Read actual PG16 datasets and durable A/B provenance, never source JSON."""
import argparse
import json
import sys
from historical_ledger_db import LedgerSafetyError, audit, connect_target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expect-database", required=True)
    parser.add_argument("--database-url-env", default="LEDGER_DATABASE_URL")
    args = parser.parse_args()
    conn = connect_target(args.expect_database,env_name=args.database_url_env)
    try:
        report = audit(conn)
        print(json.dumps(report,ensure_ascii=False,default=str))
        return 0 if report["status"] == "PASS" else 2
    finally:
        conn.rollback()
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
