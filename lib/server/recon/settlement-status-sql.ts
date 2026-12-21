// Preserve stored historical classifications and calculate missing statuses from live balances.
// Both detail reads and region totals use this expression with reconciliation alias r.
export const settlementStatusSql = `COALESCE(r.reconciliation_status,
                CASE
                  WHEN r.customer_book_amount IS NULL THEN '未对账'
                  WHEN abs(COALESCE(r.company_receivable, 0) - r.customer_book_amount) < 0.01
                    OR abs(COALESCE(r.company_receivable, 0) - r.customer_book_amount -
                      COALESCE((SELECT sum(d.difference_amount)
                        FROM recon.difference_items d
                        WHERE d.reconciliation_id = r.id AND d.deleted_at IS NULL
                          AND (d.category IN ('other', 'other_without_invoice')
                            OR NULLIF(btrim(d.invoice_no), '') IS NOT NULL)), 0)) < 0.01
                    THEN '已对清'
                  ELSE '未对清'
                END)`;
