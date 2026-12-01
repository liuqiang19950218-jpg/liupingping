-- Read-only privilege proof for the isolated PG16 clone. No GRANT is needed
-- when this query returns zero rows. Never run it against 8011 or 8000.
WITH required(table_name, column_name) AS (
  VALUES
    ('auth_sessions','revoked_at'), ('auth_sessions','revoked_reason'),
    ('auth_accounts','password_hash'), ('auth_accounts','password_changed_at'),
    ('auth_accounts','updated_at'), ('auth_accounts','active'), ('auth_accounts','session_limit'),
    ('reconciliations','company_receivable'), ('reconciliations','reconciliation_difference'),
    ('reconciliations','customer_book_amount'), ('reconciliations','reconciliation_status'),
    ('reconciliations','bad_debt_amount'), ('reconciliations','bad_debt_reason'),
    ('reconciliations','adjustment_amount'), ('reconciliations','adjustment_reason'),
    ('reconciliations','solution'), ('reconciliations','solution_date'),
    ('reconciliations','owner_name'), ('reconciliations','manual_resolution_status'),
    ('reconciliations','financial_attention'), ('reconciliations','updated_at'),
    ('reconciliations','version'),
    ('difference_items','category'), ('difference_items','invoice_no'),
    ('difference_items','invoice_date'), ('difference_items','difference_amount'),
    ('difference_items','difference_description'), ('difference_items','verification_status'),
    ('difference_items','attachment_keys'), ('difference_items','updated_at'),
    ('difference_items','version'), ('difference_items','deleted_at'),
    ('difference_items','deleted_by_account_id'), ('difference_items','deleted_reason'),
    ('followup_items','follow_status'), ('followup_items','risk_level'),
    ('followup_items','process_stage'), ('followup_items','expected_complete_at'),
    ('followup_items','next_follow_up_at'), ('followup_items','latest_follow_up_at'),
    ('followup_items','closed_at'), ('followup_items','updated_at'),
    ('followup_items','version'), ('followup_items','deleted_at'),
    ('followup_items','deleted_by_account_id'), ('followup_items','deleted_reason'),
    ('material_status','provided'), ('material_status','raw_value'),
    ('material_status','updated_at'), ('material_status','deleted_at'),
    ('material_status','deleted_by_account_id'), ('material_status','deleted_reason'),
    ('spd_dashboard_rows','deleted_at'), ('spd_dashboard_rows','deleted_by_account_id'),
    ('spd_dashboard_rows','deleted_reason'),
    ('account_attachments','deleted_at'), ('account_attachments','deleted_by_account_id'),
    ('account_attachments','deleted_reason'),
    ('ledger_datasets','is_active'), ('import_batches','status'),
    ('import_batches','skipped_count')
)
SELECT table_name, column_name
FROM required
WHERE NOT has_column_privilege(current_user, 'recon.' || table_name, column_name, 'UPDATE')
ORDER BY table_name, column_name;
