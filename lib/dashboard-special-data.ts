import { differenceReasonsByReconciliation } from "./difference-reason-summary.mjs";
import { isSettled, isUnsettled } from "./reconciliation-settlement-status.mjs";
import type { MaterialStatus, QuarterDifferenceItem, Reconciliation, SpdDashboardData } from "./api/reconciliation-api";

export type SavedSheet = { headers?: string[]; rows?: unknown[][] };
export type MaterialKind = "confirmation" | "letter" | "spd" | "stock" | "delivery" | "transit" | "writeoff";
export type MaterialDefinition = { name: string; aliases: readonly string[]; kind: MaterialKind };
export type FollowRegion = { name: string; rate: number };
export type CollectionRow = MaterialDefinition & { completed: number; total: number; rate: number; followRegions: FollowRegion[]; order: number };
export type ReplyRateRow = { name: string; replied: number; total: number; rate: number; order: number };
export type LostRow = { region: string; customer: string; amount: number; note: string };
export type UnaccountedRow = { region: string; customer: string; note: string };
export type CollectionDrillRow = {
  id: string;
  accountSet: string;
  region: string;
  customer: string;
  materialStatus: string;
  displayMaterialStatus: string;
  reconciliationStatus: string;
  companyReceivable: string;
  customerBookAmount: string;
  differenceAmount: string;
};
export type CollectionDrilldown = {
  title: string;
  description: string;
  rows: CollectionDrillRow[];
  positiveStatus: string;
  negativeStatus: string;
  isSpd: boolean;
  statusColumnLabel: string;
};
export type CollectionDrillSelection =
  | { type: "material"; material: MaterialDefinition }
  | { type: "reply"; region: string };

export const MATERIALS: readonly MaterialDefinition[] = [
  { name: "\u786e\u8ba4\u51fd", aliases: ["\u5bf9\u8d26\u786e\u8ba4\u51fd", "\u786e\u8ba4\u51fd"], kind: "confirmation" },
  { name: "\u5bf9\u8d26\u51fd", aliases: ["\u5bf9\u8d26\u51fd"], kind: "letter" },
  { name: "SPD\u786e\u8ba4\u8868", aliases: ["SPD\u786e\u8ba4\u8868", "SPD\u786e\u8ba4\u51fd"], kind: "spd" },
  { name: "SPD\u5e93\u5b58\u786e\u8ba4\u51fd", aliases: ["SPD\u5e93\u5b58\u786e\u8ba4\u51fd"], kind: "stock" },
  { name: "\u50ac\u6b3e\u51fd\u9001\u8fbe\u8bc1\u660e", aliases: ["\u50ac\u6b3e\u51fd\u9001\u8fbe\u8bc1\u660e"], kind: "delivery" },
  { name: "\u5728\u9014\u8bc1\u660e", aliases: ["\u5728\u9014\u8bc1\u660e"], kind: "transit" },
  { name: "\u7cbe\u51c6\u6838\u9500", aliases: ["\u7cbe\u51c6\u6838\u9500"], kind: "writeoff" },
];

export const PG_HEADERS = ["账套", "区域", "客户名称", "公司应收", "客户账面金额", "对账差额", "是否对清", "差额原因备注", ...MATERIALS.map((item) => item.name)];
export const materialValue = (material: MaterialStatus | undefined) => material?.rawValue ?? (material?.provided ? "已提供" : "");
export function pgSheet(rows: Reconciliation[], materialStatus: MaterialStatus[], differenceItems: QuarterDifferenceItem[], quarterCode: string): SavedSheet {
  const materialsByReconciliation = materialStatus.reduce((map, item) => {
    if (!item.reconciliationId) return map;
    const entries = map.get(item.reconciliationId) ?? new Map<string, MaterialStatus>();
    entries.set(item.materialType, item); map.set(item.reconciliationId, entries); return map;
  }, new Map<string, Map<string, MaterialStatus>>());
  const reasonsByReconciliation = differenceReasonsByReconciliation(differenceItems, quarterCode);
  return { headers: PG_HEADERS, rows: rows.map((row) => {
    const materials = materialsByReconciliation.get(row.id);
    return [row.accountSet ?? "", row.region ?? "", row.customer ?? "", row.companyReceivable ?? "", row.customerBookAmount ?? "", row.reconciliationDifference ?? "", row.reconciliationStatus ?? "", reasonsByReconciliation.get(row.id) ?? "", ...MATERIALS.map((definition) => materialValue(materials?.get(definition.name) ?? [...(materials?.values() ?? [])].find((item) => definition.aliases.includes(item.materialType))))];
  }) };
}
export function pgSpdSheet(data: SpdDashboardData | null): SavedSheet {
  return { headers: ["账套", "区域", "客户名称", "SPD确认表", "SPD库存确认函"], rows: (data?.items ?? []).map((item) => [item.accountSet ?? "", item.region ?? "", item.customer ?? "", item.spdConfirmation ?? "", item.spdInventoryConfirmation ?? ""]) };
}

export const normalize = (value: unknown) => String(value ?? "").replace(/\s/g, "");
export const cell = (row: unknown[], headers: string[], header: string) => {
  const index = headers.findIndex((item) => normalize(item) === normalize(header));
  return index < 0 ? "" : String(row[index] ?? "").trim();
};
export const materialCell = (row: unknown[], headers: string[], aliases: readonly string[]) =>
  aliases.map((header) => cell(row, headers, header)).find(Boolean) ?? "";
export const isReconciledAmount = (value: string) =>
  !["", "—", "-", "\u672a\u586b\u5199", "\u672a\u5bf9\u8d26", "null", "undefined"].includes(normalize(value));
export const isMarkedUnreconciled = (row: unknown[], headers: string[]) => {
  const statusIndex = headers.findIndex((header) => normalize(header).includes("\u662f\u5426\u5bf9\u6e05"));
  const status = statusIndex < 0 ? "" : normalize(row[statusIndex]);
  return status === "\u672a\u5bf9\u8d26" || MATERIALS.some(({ aliases }) => normalize(materialCell(row, headers, aliases)) === "\u672a\u5bf9\u8d26");
};
export const isReconciled = (row: unknown[], headers: string[]) =>
  !isMarkedUnreconciled(row, headers) && isReconciledAmount(cell(row, headers, "\u5ba2\u6237\u8d26\u9762\u91d1\u989d"));
export const isStandardMaterialEligible = (row: unknown[], headers: string[]) => {
  const status = cell(row, headers, "\u662f\u5426\u5bf9\u6e05");
  return isSettled(status) || isUnsettled(status);
};
export const isProvided = (value: string) => ["\u5df2\u63d0\u4f9b", "\u662f"].includes(normalize(value));
// SPD表的是/否都表示已经填报；只有空白才是未收集。
export const isSpdCollected = (value: string) => value.trim() !== "";
export const isReply = (value: string) => ["\u5df2\u76d6\u7ae0", "\u672a\u76d6\u7ae0", "\u5df2\u56de\u51fd", "\u5df2\u63d0\u4f9b", "\u662f"].includes(normalize(value));
export const isConfirmationReply = (value: string) => ["\u5df2\u56de\u51fd", "\u662f", "\u5df2\u63d0\u4f9b"].includes(normalize(value));
export const isCollected = (name: string, value: string) =>
  name === "\u5bf9\u8d26\u51fd" ? isReply(value) : name === "\u786e\u8ba4\u51fd" ? isConfirmationReply(value) : isProvided(value);
export const numberOf = (value: string) => {
  const parsed = Number(value.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};
export const percent = (numerator: number, denominator: number) => denominator ? (numerator / denominator) * 100 : 0;
export const formatPercent = (value: number) => `${value.toFixed(1)}%`;
export const hasReconciliationDifference = (row: unknown[], headers: string[]) =>
  Math.abs(numberOf(cell(row, headers, "\u5bf9\u8d26\u5dee\u989d"))) > 0.000001;

export const spdFieldAliases = (material: MaterialDefinition) =>
  material.name === "SPD\u786e\u8ba4\u8868"
    ? ["SPD\u786e\u8ba4\u8868", "SPD\u786e\u8ba4\u51fd"]
    : ["SPD\u5e93\u5b58\u786e\u8ba4\u51fd"];

export function spdCollectionRows(sheet?: SavedSheet) {
  const headers = sheet?.headers ?? [];
  const source = sheet?.rows ?? [];
  const accountAt = headers.findIndex((header) => normalize(header) === "\u8d26\u5957");
  const regionAt = headers.findIndex((header) => normalize(header) === "\u533a\u57df");
  const customerAt = headers.findIndex((header) => normalize(header) === "\u5ba2\u6237\u540d\u79f0");
  const hasIdentity = accountAt >= 0 || regionAt >= 0 || customerAt >= 0;
  const unique = new Map<string, unknown[]>();
  source.forEach((row, index) => {
    const key = hasIdentity
      ? [row[accountAt], row[regionAt], row[customerAt]]
          .map((value) => normalize(value))
          .join("|")
      : String(index);
    if (key.replace(/\|/g, "")) unique.set(key, row);
  });
  return [...unique.values()];
}

export function spdCollectionForMaterial(
  material: MaterialDefinition,
  spdSheet?: SavedSheet,
  order = 0,
): CollectionRow | null {
  if (material.kind !== "spd" && material.kind !== "stock") return null;
  const headers = spdSheet?.headers ?? [];
  if (!headers.length) return null;
  const population = spdCollectionRows(spdSheet);
  const aliases = spdFieldAliases(material);
  const regions = [...new Set(population.map((row) => cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199"))];
  const completed = population.filter((row) =>
    isSpdCollected(materialCell(row, headers, aliases)),
  ).length;
  const followRegions = regions
    .map((name, regionOrder) => {
      const regional = population.filter(
        (row) => (cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199") === name,
      );
      const received = regional.filter((row) =>
        isSpdCollected(materialCell(row, headers, aliases)),
      ).length;
      return { name, rate: percent(received, regional.length), order: regionOrder };
    })
    .filter((item) => item.rate < 100)
    .sort((a, b) => b.rate - a.rate || a.order - b.order)
    .map(({ name, rate }) => ({ name, rate }));
  return {
    ...material,
    completed,
    total: population.length,
    rate: percent(completed, population.length),
    followRegions,
    order,
  };
}

export function specialData(sheet?: SavedSheet, spdSheet?: SavedSheet) {
  const headers = sheet?.headers ?? [];
  const source = sheet?.rows ?? [];
  const reconciled = source.filter((row) => isReconciled(row, headers));
  const standardEligible = source.filter((row) => isStandardMaterialEligible(row, headers));
  // 在途证明只面向有对账差额、且已对账的客户。未对账客户在前一步
  // 已被排除，因此不会进入该资料的应收集数、已收集数或区域收集率。
  const transitApplicable = reconciled.filter((row) => hasReconciliationDifference(row, headers));
  const regions = [...new Set(source.map((row) => cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199"))];
  const collection = MATERIALS.map((material, order): CollectionRow => {
    const fromSpdSheet = spdCollectionForMaterial(material, spdSheet, order);
    if (fromSpdSheet) return fromSpdSheet;
    const population = material.kind === "transit" ? transitApplicable : standardEligible;
    const materialRegions = material.kind === "transit"
      ? [...new Set(population.map((row) => cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199"))]
      : regions;
    const completed = population.filter((row) => isCollected(material.name, materialCell(row, headers, material.aliases))).length;
    const followRegions = materialRegions.map((name, regionOrder) => {
      const regional = population.filter((row) => (cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199") === name);
      const received = regional.filter((row) => isCollected(material.name, materialCell(row, headers, material.aliases))).length;
      return { name, rate: percent(received, regional.length), order: regionOrder };
    }).filter((item) => item.rate < 100).sort((a, b) => b.rate - a.rate || a.order - b.order).map(({ name, rate }) => ({ name, rate }));
    return { ...material, completed, total: population.length, rate: percent(completed, population.length), followRegions, order };
  }).sort((a, b) => b.rate - a.rate || a.order - b.order);
  const replyRates = regions.map((name, order): ReplyRateRow => {
    const regional = reconciled.filter((row) => (cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199") === name);
    const replied = regional.filter((row) => normalize(materialCell(row, headers, ["\u5bf9\u8d26\u51fd"])) === "\u5df2\u76d6\u7ae0").length;
    return { name, replied, total: regional.length, rate: percent(replied, regional.length), order };
  }).sort((a, b) => b.rate - a.rate || a.order - b.order);
  const lost: LostRow[] = reconciled.map((row) => ({
    region: cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199",
    customer: cell(row, headers, "\u5ba2\u6237\u540d\u79f0") || "—",
    amount: numberOf(cell(row, headers, "\u4e22\u7968\u91d1\u989d")),
    note: cell(row, headers, "\u5dee\u989d\u539f\u56e0\u5907\u6ce8"),
  })).filter((row) => row.amount !== 0);
  const unaccounted: UnaccountedRow[] = source.filter((row) => !isReconciled(row, headers)).map((row) => ({
    region: cell(row, headers, "\u533a\u57df") || "\u672a\u586b\u5199",
    customer: cell(row, headers, "\u5ba2\u6237\u540d\u79f0") || "—",
    note: cell(row, headers, "\u5dee\u989d\u539f\u56e0\u5907\u6ce8"),
  }));
  return { collection, replyRates, lost, unaccounted };
}

export function withSpdSummary(data: ReturnType<typeof specialData>, spdDashboard: SpdDashboardData | null) {
  if (!spdDashboard) return data;
  const summaryFor = (kind: MaterialKind) => kind === "spd" ? spdDashboard.summary.spdConfirmation : spdDashboard.summary.spdInventoryConfirmation;
  return {
    ...data,
    collection: data.collection.map((item) => {
      if (item.kind !== "spd" && item.kind !== "stock") return item;
      const summary = summaryFor(item.kind);
      return { ...item, completed: summary.submitted, total: summary.total, rate: summary.submissionRate ?? 0, followRegions: [] };
    }),
  };
}
