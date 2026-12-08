"""Database inventory/import/provenance; no default file or database target.

Only explicit first-import/attestation reads source files. Daily audit reads PG.
Writes are restricted to a named, loopback, non-default-port test database.
"""
import hashlib
import json
import os
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import urlsplit, unquote


class LedgerSafetyError(Exception):
    pass


def digest(keys):
    return hashlib.sha256(json.dumps(sorted(keys), ensure_ascii=False,
                                    separators=(",", ":")).encode()).hexdigest()


def key(invoice, day, amount):
    invoice = str(invoice).strip()
    if not invoice or "|" in invoice or any(ord(c) < 32 for c in invoice):
        raise LedgerSafetyError("INVALID_INVOICE_KEY")
    day = str(day)
    if not re.fullmatch(r"\d{8}", day):
        raise LedgerSafetyError("INVALID_DATE")
    date(int(day[:4]), int(day[4:6]), int(day[6:]))
    money = Decimal(str(amount))
    if not money.is_finite() or money != money.quantize(Decimal(".01")):
        raise LedgerSafetyError("AMOUNT_PRECISION_LOSS")
    if abs(money) >= Decimal("10000000000000000"):
        raise LedgerSafetyError("AMOUNT_OUT_OF_RANGE")
    if money == 0:
        money = abs(money)
    return f"{invoice}|{day}|{money:.2f}"


def load_first_import(keys_file, lookup_file):
    """Explicit one-time input, preserving the old Path A date eligibility."""
    kb, lb = Path(keys_file).read_bytes(), Path(lookup_file).read_bytes()
    keys = json.loads(kb, parse_float=Decimal)
    lookup = json.loads(lb, parse_float=Decimal)
    if not isinstance(keys, list) or not isinstance(lookup, dict):
        raise LedgerSafetyError("INVALID_SOURCE_SHAPE")
    a, b, legacy_keys, anomalies = set(), set(), set(), {}
    ignored_dates = duplicate_b = 0
    def invalid(reason):
        anomalies[reason] = anomalies.get(reason, 0) + 1
    for raw in keys:
        try:
            if not isinstance(raw, str) or len(raw.split("|")) != 3:
                raise LedgerSafetyError("INVALID_KEYSET_ROW")
            invoice, day, amount = raw.split("|")
            if not re.fullmatch(r"-?\d+\.\d{2}", amount):
                raise LedgerSafetyError("INVALID_KEYSET_AMOUNT_FORMAT")
            canonical = key(invoice, day, amount)
            legacy_keys.add(f"{invoice.strip()}|{day}|{amount}")
            duplicate_b += canonical in b
            b.add(canonical)
        except (LedgerSafetyError, ValueError, InvalidOperation) as exc:
            invalid(str(exc) if isinstance(exc, LedgerSafetyError) else "INVALID_DATE_OR_AMOUNT")
    for invoice, value in lookup.items():
        if not isinstance(value, dict) or not isinstance(value.get("dates"), list):
            invalid("INVALID_LOOKUP_ROW")
            continue
        for raw_date in value["dates"]:
            # HTML date-input YYYY-MM-DD compared literally in old Path A.
            if not isinstance(raw_date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_date):
                ignored_dates += 1
                continue
            try:
                a.add(key(invoice, raw_date.replace("-", ""), value.get("amount")))
                legacy_keys.add(f"{invoice.strip()}|{raw_date.replace('-', '')}|{Decimal(str(value['amount'])):.2f}")
            except (LedgerSafetyError, ValueError, InvalidOperation):
                invalid("INVALID_LOOKUP_DATE_OR_AMOUNT")
    manifest = {
        "format": "canonical-json-v1", "legacy_union_sha256": digest(legacy_keys),
        "legacy_negative_zero_keys": sum(k.endswith("|-0.00") for k in legacy_keys),
        "keys_sha256": hashlib.sha256(kb).hexdigest(),
        "lookup_sha256": hashlib.sha256(lb).hexdigest(), "path_a_count": len(a),
        "path_b_count": len(b), "intersection_count": len(a & b),
        "a_only_count": len(a-b), "b_only_count": len(b-a),
        "union_count": len(a|b), "union_sha256": digest(a|b),
        "path_a_sha256": digest(a), "path_b_sha256": digest(b),
        "duplicate_keyset_inputs": duplicate_b, "ineligible_path_a_dates": ignored_dates,
        "anomalies": anomalies,
    }
    return a, b, manifest


def connect_target(expected_database, write=False, env_name="LEDGER_DATABASE_URL", actor_account_id=None):
    dsn = os.environ.get(env_name, "")
    if not dsn:
        raise LedgerSafetyError("DATABASE_NOT_CONFIGURED")
    parsed = urlsplit(dsn)
    if parsed.scheme not in ("postgres", "postgresql") or parsed.query or parsed.fragment:
        raise LedgerSafetyError("INVALID_EXPLICIT_DATABASE_URL")
    if unquote(parsed.path.lstrip("/")) != expected_database or not expected_database:
        raise LedgerSafetyError("DATABASE_IDENTITY_MISMATCH")
    if write and (parsed.hostname != "127.0.0.1" or not parsed.port or parsed.port < 1024
                  or parsed.port == 5432
                  or not re.fullmatch(r"quarterly_recon_ledger_test_[a-z0-9_]+", expected_database)):
        raise LedgerSafetyError("WRITES_REQUIRE_ISOLATED_LOOPBACK_TEST_TARGET")
    # The only supported offline writer is the shared administrator account.
    # Never infer an individual operator from the database login or a session.
    if write and actor_account_id != "ADMIN":
        raise LedgerSafetyError("EXPLICIT_ADMIN_ACTOR_REQUIRED")
    if not write and actor_account_id is not None:
        raise LedgerSafetyError("ACTOR_REQUIRES_WRITE_TRANSACTION")
    import psycopg
    from psycopg.rows import dict_row
    conn = psycopg.connect(dsn, connect_timeout=5, row_factory=dict_row, autocommit=True)
    try:
        conn.execute("BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE" if write else "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        identity = conn.execute("SELECT current_database() AS database, current_setting('server_version_num')::int AS version").fetchone()
        if identity["database"] != expected_database or not 160000 <= identity["version"] < 170000:
            raise LedgerSafetyError("EXPECTED_POSTGRESQL16_DATABASE_REQUIRED")
        if write:
            # The third argument makes this LOCAL to the open transaction.
            conn.execute("SELECT set_config('recon.actor_account_id', %s, true)", (actor_account_id,))
        return conn
    except Exception:
        conn.close()
        raise


def dataset_records(conn, dataset_id):
    rows = conn.execute("""SELECT source_row_key, invoice_no_normalized,
        to_char(invoice_date,'YYYYMMDD') AS day, invoice_amount::text AS amount
        FROM recon.ledger_verification_entries WHERE dataset_id=%s""", (dataset_id,)).fetchall()
    source_keys = [x["source_row_key"] for x in rows]
    actual = []
    invalid = noncanonical = representation_only = 0
    for row in rows:
        try:
            canonical = key(row["invoice_no_normalized"], row["day"], row["amount"])
            actual.append(canonical)
            try:
                parts = row["source_row_key"].split("|")
                source_canonical = key(*parts) if len(parts) == 3 else None
                noncanonical += source_canonical != canonical
                representation_only += source_canonical == canonical and row["source_row_key"] != canonical
            except (LedgerSafetyError, ValueError, InvalidOperation):
                noncanonical += 1
        except (LedgerSafetyError, ValueError, InvalidOperation):
            invalid += 1
    return {"actual_count": len(rows), "unique_source_keys": len(set(source_keys)),
            "unique_business_keys": len(set(actual)), "business_sha256": digest(set(actual)),
            "duplicate_business_keys": len(actual)-len(set(actual)),
            "noncanonical_source_keys": noncanonical, "invalid_business_keys": invalid,
            "representation_only_source_keys": representation_only}, set(actual)


def inventory(conn):
    datasets = conn.execute("""SELECT id::text, dataset_type, version, is_active, quarter_id::text,
        source_sha256, row_count, imported_at::text FROM recon.ledger_datasets
        ORDER BY dataset_type, version, id""").fetchall()
    for dataset in datasets:
        summary, _ = dataset_records(conn, dataset["id"])
        dataset.update(summary)
        dataset["declared_count_matches"] = dataset["row_count"] == summary["actual_count"]
    orphan = conn.execute("""SELECT count(*)::int AS count FROM recon.ledger_verification_entries e
        LEFT JOIN recon.ledger_datasets d ON e.dataset_id=d.id WHERE d.id IS NULL""").fetchone()["count"]
    migration = conn.execute("SELECT version FROM recon.schema_migrations ORDER BY version").fetchall()
    return {"datasets":datasets, "orphan_entries":orphan,
            "migration_versions":[x["version"] for x in migration]}


def audit(conn):
    report = inventory(conn)
    report["batch_audits"] = []
    if not conn.execute("SELECT to_regclass('recon.ledger_import_batches') AS name").fetchone()["name"]:
        report.update(status="BLOCKED",provenance="NOT_RECORDED",requires_first_import="YES" if not any(x["dataset_type"]=="HISTORICAL_BASE" for x in report["datasets"]) else "UNKNOWN")
        return report
    batches = conn.execute("""SELECT id::text, import_version, dataset_id::text, manifest,
        inserted_count, committed_at::text FROM recon.ledger_import_batches ORDER BY committed_at""").fetchall()
    for batch in batches:
        members = conn.execute("SELECT source_path,source_row_key FROM recon.ledger_import_source_keys WHERE batch_id=%s",(batch["id"],)).fetchall()
        a = {x["source_row_key"] for x in members if x["source_path"] == "A"}
        b = {x["source_row_key"] for x in members if x["source_path"] == "B"}
        _, actual = dataset_records(conn,batch["dataset_id"])
        facts = dict(path_a_count=len(a),path_b_count=len(b),intersection_count=len(a&b),
                     a_only_count=len(a-b),b_only_count=len(b-a),union_count=len(a|b),
                     union_sha256=digest(a|b),path_a_sha256=digest(a),path_b_sha256=digest(b))
        mismatch = [k for k,v in facts.items() if batch["manifest"].get(k) != v]
        batch.update(actual_provenance=facts,manifest_mismatches=mismatch,
                     missing_business_keys=len((a|b)-actual),unexpected_business_keys=len(actual-(a|b)))
        batch["status"] = "PASS" if not mismatch and actual == (a|b) else "FAIL"
        report["batch_audits"].append(batch)
    active = [x for x in report["datasets"] if x["dataset_type"] == "HISTORICAL_BASE" and x["is_active"]]
    bad = any(not x["declared_count_matches"] or x["duplicate_business_keys"] or x["noncanonical_source_keys"] or x["invalid_business_keys"]
              or (x["dataset_type"] == "HISTORICAL_BASE" and x["quarter_id"] is not None)
              or (x["dataset_type"] == "CURRENT_YEAR_QUARTER" and x["quarter_id"] is None)
              for x in report["datasets"])
    bad = bad or any(x["status"]!="PASS" for x in report["batch_audits"])
    proven = len(active)==1 and any(x["dataset_id"]==active[0]["id"] and x["status"]=="PASS"
                                  for x in report["batch_audits"])
    report.update(status="PASS" if proven and not bad and not report["orphan_entries"] else "BLOCKED",
                  provenance="RECORDED" if proven else "UNPROVEN",
                  requires_first_import="NO" if proven and not bad else "YES" if not any(x["dataset_type"]=="HISTORICAL_BASE" for x in report["datasets"]) else "UNKNOWN")
    return report


def import_once(conn,a,b,manifest,import_version,dataset_id=None,repair_missing=False):
    from psycopg.types.json import Jsonb
    if manifest["anomalies"] or not (a|b):
        raise LedgerSafetyError("SOURCE_ANOMALIES_OR_EMPTY_UNION")
    conn.execute("SELECT pg_advisory_xact_lock(hashtext('v3-historical-ledger-import'))")
    # Advisory serialization plus the existing unique constraints reject
    # concurrent imports without granting the importer full-table UPDATE/DELETE.
    before = inventory(conn)
    prior = conn.execute("SELECT dataset_id::text,manifest FROM recon.ledger_import_batches WHERE import_version=%s",(import_version,)).fetchone()
    if prior:
        if prior["manifest"]!=manifest or (dataset_id and prior["dataset_id"]!=dataset_id):
            raise LedgerSafetyError("IMPORT_VERSION_COLLISION")
        if audit(conn)["status"]!="PASS":
            raise LedgerSafetyError("IDEMPOTENT_REPLAY_DATABASE_DRIFT")
        return dict(status="PASS",action="ALREADY_IMPORTED_NO_WRITE",before=before,after=before,
                    manifest=manifest,dataset_id=prior["dataset_id"],inserted=0)
    if dataset_id:
        dataset = conn.execute("SELECT * FROM recon.ledger_datasets WHERE id=%s",(dataset_id,)).fetchone()
        if not dataset or dataset["dataset_type"]!="HISTORICAL_BASE" or not dataset["is_active"] or dataset["quarter_id"]:
            raise LedgerSafetyError("EXPLICIT_ACTIVE_HISTORICAL_DATASET_REQUIRED")
    else:
        if conn.execute("SELECT 1 FROM recon.ledger_datasets WHERE dataset_type='HISTORICAL_BASE'").fetchone():
            raise LedgerSafetyError("EXISTING_HISTORY_REQUIRES_EXPLICIT_DATASET_ID")
        dataset_id = str(conn.execute("""INSERT INTO recon.ledger_datasets
            (dataset_type,version,is_active,source_file_name,source_sha256,source_payload,row_count)
            VALUES ('HISTORICAL_BASE',1,true,'controlled-first-import',%s,%s,0) RETURNING id""",
            (manifest["union_sha256"],Jsonb({"first_import":manifest}))).fetchone()["id"])
    summary, actual = dataset_records(conn,dataset_id)
    expected = a|b
    if summary["noncanonical_source_keys"] or summary["duplicate_business_keys"] or summary["invalid_business_keys"] or actual-expected:
        raise LedgerSafetyError("EXISTING_DATA_CONFLICT_NO_OVERWRITE")
    missing = expected-actual
    if actual and missing and not repair_missing:
        raise LedgerSafetyError("MISSING_ROWS_REQUIRE_EXPLICIT_REPAIR")
    with conn.cursor().copy("""COPY recon.ledger_verification_entries
        (dataset_id,source_row_key,invoice_no_raw,invoice_no_normalized,invoice_date_raw,invoice_date,invoice_amount)
        FROM STDIN""") as copy:
        for canonical in sorted(missing):
            invoice,day,amount = canonical.split("|")
            copy.write_row((dataset_id,canonical,invoice,invoice,day,f"{day[:4]}-{day[4:6]}-{day[6:]}",amount))
    conn.execute("UPDATE recon.ledger_datasets SET row_count=%s WHERE id=%s",(len(expected),dataset_id))
    summary, after_keys = dataset_records(conn,dataset_id)
    if after_keys!=expected or summary["actual_count"]!=len(expected):
        raise LedgerSafetyError("POST_IMPORT_MISMATCH_ROLLBACK")
    after = inventory(conn)
    batch_id = conn.execute("""INSERT INTO recon.ledger_import_batches
        (import_version,dataset_id,manifest,before_summary,after_summary,inserted_count)
        VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
        (import_version,dataset_id,Jsonb(manifest),Jsonb(before),Jsonb(after),len(missing))).fetchone()["id"]
    with conn.cursor().copy("COPY recon.ledger_import_source_keys(batch_id,source_path,source_row_key) FROM STDIN") as copy:
        for path,keys in (("A",a),("B",b)):
            for canonical in sorted(keys):
                copy.write_row((batch_id,path,canonical))
    if audit(conn)["status"]!="PASS":
        raise LedgerSafetyError("PROVENANCE_VALIDATION_ROLLBACK")
    return dict(status="PASS",action="IMPORTED" if missing else "ATTESTED_EXISTING_COMPLETE_DATA",
                dataset_id=dataset_id,inserted=len(missing),manifest=manifest,before=before,after=after)
