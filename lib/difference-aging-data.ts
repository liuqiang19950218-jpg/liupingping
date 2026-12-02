import type { CockpitRow } from "../app/cockpit-data";
import { formatDifferenceCategoryLabel } from "./ui-business-labels.mjs";
export type AgingLevel = "normal" | "attention" | "highAttention" | "highRisk";

export type DifferenceAgingDetail = {
  id: string;
  reconciliationId: string;
  quarter: string;
  accountSet: string;
  accountSetId: string;
  customer: string;
  customerId: string;
  region: string;
  invoiceNo: string;
  invoiceId: string;
  invoiceDate: string;
  agingDays: number;
  differenceAmount: number;
  differenceReason: string;
  reconciliationStatus: string;
  owner: string;
  ownerId: string;
  followStatus: string;
};

export type AgingBucket = {
  level: AgingLevel;
  label: string;
  status: string;
  amount: number;
  percentage: number;
  customerCount: number;
  invoiceCount: number;
  details: DifferenceAgingDetail[];
};

const DEFINITION: Array<Pick<AgingBucket, "level" | "label" | "status">> = [
  { level: "normal", label: "≤90天", status: "正常" },
  { level: "attention", label: "91–180天", status: "关注" },
  { level: "highAttention", label: "181–365天", status: "重点关注" },
  { level: "highRisk", label: ">365天", status: "高风险" },
];

export const getAgingLevel = (days: number): AgingLevel => {
  if (days <= 90) return "normal";
  if (days <= 180) return "attention";
  if (days <= 365) return "highAttention";
  return "highRisk";
};

export const withinAgingLevel = (days: number, level: AgingLevel) =>
  getAgingLevel(days) === level;

const parseDate = (value: string) => {
  const matched = String(value).match(/(19|20)\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}/);
  if (!matched) return null;
  const parts = matched[0].match(/\d+/g);
  if (!parts || parts.length < 3) return null;
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return Number.isNaN(date.getTime()) ? null : date;
};

const normalizeDate = (value: string) => {
  const parsed = parseDate(value);
  if (!parsed) return value || "—";
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
};

export const quarterEndDate = (quarter: string) => {
  const match = String(quarter).match(/(20\d{2}).*?([1-4])/);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) * 3, 0);
};

export const buildDifferenceAgingBuckets = (rows: CockpitRow[], quarter: string) => {
  const cutoff = quarterEndDate(quarter);
  const details: DifferenceAgingDetail[] = cutoff
    ? rows.flatMap((row) =>
        (row.differenceInvoices ?? []).flatMap((invoice, index) => {
          const invoiceDate = parseDate(invoice.date);
          if (!invoiceDate) return [];
          const agingDays = Math.max(0, Math.floor((cutoff.getTime() - invoiceDate.getTime()) / 86400000));
          const invoiceNo = String(invoice.invoice ?? "").trim();
          return [{
            id: `${row.id}-${invoice.category}-${invoiceNo}-${index}`,
            reconciliationId: row.id,
            quarter: row.quarter,
            accountSet: row.accountSet,
            accountSetId: row.accountSet,
            customer: row.customer,
            customerId: row.id,
            region: row.region,
            invoiceNo,
            invoiceId: `${row.id}-${invoiceNo}`,
            invoiceDate: normalizeDate(invoice.date),
            agingDays,
            differenceAmount: Math.abs(invoice.amount),
            // Prefer the invoice-level 差额说明 from quarterly details. If it has
            // not been filled in, retain the original invoice difference category
            // (在途、退票、丢票、仪器设备、其他等) as the business fallback.
            differenceReason: String(invoice.note ?? "").trim() || formatDifferenceCategoryLabel(invoice.category),
            reconciliationStatus: !row.filled ? "未对账" : row.cleared ? "已对清" : "未对清",
            owner: row.owner,
            ownerId: row.owner,
            followStatus: row.followStatus,
          }];
        }),
      )
    : [];
  const total = details.reduce((sum, item) => sum + item.differenceAmount, 0);
  return DEFINITION.map((definition) => {
    const grouped = details.filter((detail) => withinAgingLevel(detail.agingDays, definition.level));
    const amount = grouped.reduce((sum, item) => sum + item.differenceAmount, 0);
    return {
      ...definition,
      amount,
      percentage: total ? Number(((amount / total) * 100).toFixed(1)) : 0,
      customerCount: new Set(grouped.map((item) => `${item.accountSetId}__${item.customerId}`)).size,
      invoiceCount: new Set(grouped.map((item) => item.invoiceId || `${item.accountSetId}__${item.customerId}__${item.invoiceNo}`)).size,
      details: grouped,
    } satisfies AgingBucket;
  });
};
