import { settlementStatusSql } from "./settlement-status-sql";
import { withPostgresClient } from "../../../db/postgres";

export type RegionSummary = {
  region: string;
  customerCount: number;
  settledCount: number;
  unsettledCount: number;
  unreconciledCount: number;
  companyReceivable: string;
  settledReceivable: string;
  unreconciledAmount: string;
  pendingConfirmationAmount: string;
  unresolvedDifferenceAmount: string;
  adjustmentAmount: string;
  badDebtAmount: string;
  lostInvoiceAmount: string;
  transitAmount: string;
  returnedAmount: string;
  instrumentAmount: string;
  otherAmount: string;
  effectiveReplyCount: number;
  materialCollectedCount: number;
  overdueCustomerCount: number;
  overdueAmount: string;
};

// Aggregate output has no customer identifier, invoice, owner, or account set.
export async function getRegionSummary(code: string): Promise<RegionSummary[]> {
  return withPostgresClient(async (client) => {
    const result = await client.query(`
      WITH rows AS (
        SELECT r.id, c.region_id, ${settlementStatusSql} AS reconciliation_status, r.customer_book_amount,
               r.company_receivable AS receivable,
               r.reconciliation_difference AS difference,
               r.solution_date, r.manual_resolution_status,
               r.adjustment_amount, r.bad_debt_amount
        FROM recon.reconciliations r
        JOIN recon.quarters q ON q.id=r.quarter_id
        JOIN recon.customers c ON c.id=r.customer_id
        WHERE q.code=$1
      ), reply AS (
        SELECT DISTINCT reconciliation_id FROM recon.material_status
        WHERE deleted_at IS NULL AND material_type='对账函'
          AND regexp_replace(raw_value,'[[:space:]]','','g')='已盖章'
      ), material AS (
        SELECT DISTINCT reconciliation_id FROM recon.material_status
        WHERE deleted_at IS NULL AND provided=true
      ), latest_event AS (
        SELECT f.reconciliation_id, MAX(e.occurred_at::date) AS event_date
        FROM recon.followup_items f
        LEFT JOIN recon.followup_events e ON e.followup_item_id=f.id
        WHERE f.deleted_at IS NULL
        GROUP BY f.reconciliation_id
      ), detail AS (
        SELECT d.reconciliation_id,
          COALESCE(SUM(d.difference_amount) FILTER (WHERE d.category='transit'),0) AS transit_amount,
          COALESCE(SUM(d.difference_amount) FILTER (WHERE d.category IN ('returned','returned_invoice')),0) AS returned_amount,
          COALESCE(SUM(d.difference_amount) FILTER (WHERE d.category IN ('lost','lost_invoice')),0) AS lost_amount,
          COALESCE(SUM(d.difference_amount) FILTER (WHERE d.category IN ('instrument','equipment')),0) AS instrument_amount,
          COALESCE(SUM(d.difference_amount) FILTER (WHERE d.category IN ('otherInvoice','other_with_invoice','other','other_without_invoice')),0) AS other_amount
        FROM recon.difference_items d
        WHERE d.deleted_at IS NULL
        GROUP BY d.reconciliation_id
      ), facts AS (
        SELECT r.*,
          r.solution_date IS NOT NULL AND r.difference IS NOT NULL
            AND r.manual_resolution_status IS DISTINCT FROM 'resolved' AS open_problem,
          r.solution_date IS NOT NULL AND r.difference IS NOT NULL
            AND r.manual_resolution_status IS DISTINCT FROM 'resolved'
            AND CURRENT_DATE - COALESCE(e.event_date,r.solution_date) > 0 AS overdue,
          COALESCE(d.lost_amount,0) AS lost_amount,
          COALESCE(d.transit_amount,0) AS transit_amount,
          COALESCE(d.returned_amount,0) AS returned_amount,
          COALESCE(d.instrument_amount,0) AS instrument_amount,
          COALESCE(d.other_amount,0) AS other_amount,
          reply.reconciliation_id IS NOT NULL AS replied,
          material.reconciliation_id IS NOT NULL AS collected
        FROM rows r
        LEFT JOIN latest_event e ON e.reconciliation_id=r.id
        LEFT JOIN detail d ON d.reconciliation_id=r.id
        LEFT JOIN reply ON reply.reconciliation_id=r.id
        LEFT JOIN material ON material.reconciliation_id=r.id
      )
      SELECT COALESCE(reg.name,'未填写') AS region, count(r.id)::int AS customer_count,
        count(r.id) FILTER (WHERE r.reconciliation_status='已对清')::int AS settled_count,
        count(r.id) FILTER (WHERE r.reconciliation_status='未对清')::int AS unsettled_count,
        count(r.id) FILTER (WHERE r.reconciliation_status='未对账')::int AS unreconciled_count,
        COALESCE(sum(r.receivable) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS company_receivable,
        COALESCE(sum(r.receivable) FILTER (WHERE r.reconciliation_status='已对清'),0)::text AS settled_receivable,
        COALESCE(sum(abs(r.receivable)) FILTER (WHERE r.reconciliation_status='未对账'),0)::text AS unreconciled_amount,
        COALESCE(sum(abs(r.receivable)) FILTER (WHERE r.reconciliation_status='未对清'),0)::text AS pending_confirmation_amount,
        COALESCE(sum(abs(r.difference)) FILTER (WHERE r.open_problem),0)::text AS unresolved_difference_amount,
        COALESCE(sum(abs(r.adjustment_amount)) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS adjustment_amount,
        COALESCE(sum(abs(r.bad_debt_amount)) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS bad_debt_amount,
        COALESCE(sum(abs(r.lost_amount)) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS lost_invoice_amount,
        COALESCE(sum(r.transit_amount) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS transit_amount,
        COALESCE(sum(r.returned_amount) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS returned_amount,
        COALESCE(sum(r.instrument_amount) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS instrument_amount,
        COALESCE(sum(r.other_amount) FILTER (WHERE r.reconciliation_status IN ('已对清','未对清')),0)::text AS other_amount,
        count(r.id) FILTER (WHERE r.replied AND r.customer_book_amount IS NOT NULL AND r.reconciliation_status IS DISTINCT FROM '未对账')::int AS effective_reply_count,
        count(r.id) FILTER (WHERE r.collected)::int AS material_collected_count,
        count(r.id) FILTER (WHERE r.overdue)::int AS overdue_customer_count,
        COALESCE(sum(abs(r.difference)) FILTER (WHERE r.overdue),0)::text AS overdue_amount
      FROM facts r
      LEFT JOIN recon.regions reg ON r.region_id=reg.id
      GROUP BY reg.id,reg.name ORDER BY reg.name`, [code]);
    return result.rows.map((row: Record<string, unknown>) => ({
      region: String(row.region), customerCount: Number(row.customer_count),
      settledCount: Number(row.settled_count), unreconciledCount: Number(row.unreconciled_count),
      unsettledCount: Number(row.unsettled_count),
      companyReceivable: String(row.company_receivable), settledReceivable: String(row.settled_receivable),
      unreconciledAmount: String(row.unreconciled_amount),
      pendingConfirmationAmount: String(row.pending_confirmation_amount),
      unresolvedDifferenceAmount: String(row.unresolved_difference_amount),
      adjustmentAmount: String(row.adjustment_amount), badDebtAmount: String(row.bad_debt_amount),
      lostInvoiceAmount: String(row.lost_invoice_amount),
      transitAmount: String(row.transit_amount), returnedAmount: String(row.returned_amount),
      instrumentAmount: String(row.instrument_amount), otherAmount: String(row.other_amount),
      effectiveReplyCount: Number(row.effective_reply_count), materialCollectedCount: Number(row.material_collected_count),
      overdueCustomerCount: Number(row.overdue_customer_count), overdueAmount: String(row.overdue_amount),
    }));
  });
}
