"use client";
import type { GlobalDisplay } from "../lib/dashboard-display";
import type { DashboardCustomerLists } from "../lib/dashboard-customer-lists";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { reconciliationApi, type RegionSummary, type MaterialStatus, type Quarter, type QuarterDifferenceItem, type QuarterFollowupItem, type ReadPurpose, type Reconciliation, type SpdDashboardData } from "../lib/api/reconciliation-api";

const SELECTED_QUARTER_KEY = "postgres-quarterly-reconciliation-selected-quarter";

export type DashboardQuarter = Quarter & { label: string };
export type DashboardData = {
  customerLists: DashboardCustomerLists | null;
  customerListsLoading: boolean;
  customerListsError: string | null;
  display: GlobalDisplay | null;
  displayLoading: boolean;
  displayError: string | null;
  purpose: ReadPurpose;
  quarters: DashboardQuarter[];
  quarter: DashboardQuarter | null;
  rows: Reconciliation[];
  reconciliationById: Map<string, Reconciliation>;
  differenceItems: QuarterDifferenceItem[];
  differencesByReconciliation: Map<string, QuarterDifferenceItem[]>;
  followups: QuarterFollowupItem[];
  followupsByReconciliation: Map<string, QuarterFollowupItem[]>;
  materialStatus: MaterialStatus[];
  spdDashboard: SpdDashboardData | null;
  globalSummary: RegionSummary[];
  loading: boolean;
  error: string | null;
  selectQuarter: (code: string) => void;
  refresh: () => void;
};

const DashboardDataContext = createContext<DashboardData | null>(null);

const labelOf = (quarter: Quarter) => `${quarter.year} Q${quarter.quarter}`;

export function moneyToCents(value: string | null): bigint | null {
  if (value === null || !value.trim()) return null;
  const match = value.trim().match(/^(-?)(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -cents : cents;
}

export function formatCents(cents: bigint, maximumFractionDigits = 2) {
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  const integer = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, "0");
  const grouped = integer.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (maximumFractionDigits === 0 || fraction === "00") return `${sign}${grouped}`;
  return `${sign}${grouped}.${maximumFractionDigits === 1 ? fraction[0] : fraction}`;
}

export function DashboardDataProvider({ children, purpose = "dashboard" }: { children: ReactNode; purpose?: ReadPurpose }) {
  const [quarters, setQuarters] = useState<DashboardQuarter[]>([]);
  const [quarterCode, setQuarterCode] = useState("");
  const [rows, setRows] = useState<Reconciliation[]>([]);
  const [differenceItems, setDifferenceItems] = useState<QuarterDifferenceItem[]>([]);
  const [followups, setFollowups] = useState<QuarterFollowupItem[]>([]);
  const [materialStatus, setMaterialStatus] = useState<MaterialStatus[]>([]);
  const [spdDashboard, setSpdDashboard] = useState<SpdDashboardData | null>(null);
  const [globalSummary, setGlobalSummary] = useState<RegionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [displayState, setDisplayState] = useState<(GlobalDisplay & { quarter: string }) | null>(null);
  const [displayLoading, setDisplayLoading] = useState(false);
  const [displayError, setDisplayError] = useState<string | null>(null);
  const [customerListsState, setCustomerListsState] = useState<(DashboardCustomerLists & { quarter: string }) | null>(null);
  const [customerListsLoading, setCustomerListsLoading] = useState(false);
  const [customerListsError, setCustomerListsError] = useState<string | null>(null);
  useEffect(() => {
    if (!quarterCode || purpose !== "dashboard") return;
    const controller = new AbortController();
    setCustomerListsLoading(true);
    setCustomerListsError(null);
    reconciliationApi.getDashboardCustomerLists(quarterCode, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setCustomerListsState(value); })
      .catch((error: unknown) => { if (!controller.signal.aborted) { setCustomerListsState(null); setCustomerListsError(error instanceof Error ? error.message : "客户名单读取失败"); } })
      .finally(() => { if (!controller.signal.aborted) setCustomerListsLoading(false); });
    return () => controller.abort();
  }, [quarterCode, revision, purpose]);
  useEffect(() => {
    if (!quarterCode || purpose !== "dashboard") return;
    const controller = new AbortController();
    setDisplayLoading(true);
    setDisplayError(null);
    reconciliationApi.getDashboardDisplay(quarterCode, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setDisplayState(value); })
      .catch((error: unknown) => { if (!controller.signal.aborted) { setDisplayState(null); setDisplayError(error instanceof Error ? error.message : "全区域展示读取失败"); } })
      .finally(() => { if (!controller.signal.aborted) setDisplayLoading(false); });
    return () => controller.abort();
  }, [quarterCode, revision, purpose]);


  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    reconciliationApi.listQuarters(controller.signal, purpose)
      .then(({ quarters: value }) => {
        if (controller.signal.aborted) return;
        const next = [...value].sort((a, b) => b.code.localeCompare(a.code)).map((item) => ({ ...item, label: labelOf(item) }));
        setQuarters(next);
        setQuarterCode((current) => {
          const preferred = current || (typeof window === "undefined" ? "" : localStorage.getItem(SELECTED_QUARTER_KEY) ?? "");
          return next.some((item) => item.code === preferred) ? preferred : next[0]?.code ?? "";
        });
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "无法读取季度数据");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    if (!quarterCode) { setRows([]); setDifferenceItems([]); setFollowups([]); setMaterialStatus([]); setSpdDashboard(null); setGlobalSummary([]); return; }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    Promise.all([
      reconciliationApi.list(quarterCode, controller.signal, purpose),
      reconciliationApi.listQuarterDifferenceItems(quarterCode, controller.signal, purpose),
      reconciliationApi.listQuarterFollowups(quarterCode, controller.signal, purpose),
      reconciliationApi.getMaterialStatus(quarterCode, undefined, controller.signal, purpose),
      reconciliationApi.getSpdDashboard(quarterCode, controller.signal, purpose),
      reconciliationApi.getDashboardSummary(quarterCode, controller.signal),
    ])
      .then(([reconciliationResult, differenceResult, followupResult, materialResult, spdResult, summaryResult]) => {
        if (controller.signal.aborted) return;
        setRows(reconciliationResult.reconciliations);
        setDifferenceItems(differenceResult.items);
        setFollowups(followupResult.items);
        setMaterialStatus(materialResult.material);
        setSpdDashboard(spdResult);
        setGlobalSummary(summaryResult.regions);
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]); setDifferenceItems([]); setFollowups([]); setMaterialStatus([]); setSpdDashboard(null); setGlobalSummary([]);
          setError(caught instanceof Error ? caught.message : "无法读取本季度看板数据");
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [quarterCode, revision, purpose]);

  const value = useMemo<DashboardData>(() => {
    const reconciliationById = new Map(rows.map((item) => [item.id, item]));
    const group = <T extends { reconciliationId: string }>(items: T[]) => items.reduce((result, item) => {
      const list = result.get(item.reconciliationId) ?? [];
      list.push(item); result.set(item.reconciliationId, list); return result;
    }, new Map<string, T[]>());
    return ({
    customerLists: customerListsState?.quarter === quarterCode ? customerListsState : null,
    customerListsLoading,
    customerListsError,
    display: displayState?.quarter === quarterCode ? displayState : null,
    displayLoading,
    displayError,
    purpose,
    quarters,
    quarter: quarters.find((item) => item.code === quarterCode) ?? null,
    rows,
    reconciliationById,
    differenceItems,
    differencesByReconciliation: group(differenceItems),
    followups,
    followupsByReconciliation: group(followups),
    materialStatus,
    spdDashboard,
    globalSummary,
    loading,
    error,
    selectQuarter: (code) => {
      localStorage.setItem(SELECTED_QUARTER_KEY, code);
      setQuarterCode(code);
    },
    refresh: () => setRevision((current) => current + 1),
  });
  }, [customerListsState, customerListsLoading, customerListsError, displayState, displayLoading, displayError, purpose, quarters, quarterCode, rows, differenceItems, followups, materialStatus, spdDashboard, globalSummary, loading, error]);

  return <DashboardDataContext.Provider value={value}>{children}</DashboardDataContext.Provider>;
}

export function useDashboardData() {
  const value = useContext(DashboardDataContext);
  if (!value) throw new Error("DashboardDataProvider is required");
  return value;
}

export function useAllDashboardQuarterRows() {
  const { quarters, quarter, rows: currentRows, purpose } = useDashboardData();
  const [rowsByQuarter, setRowsByQuarter] = useState<Record<string, Reconciliation[]>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!quarters.length) { setRowsByQuarter({}); return; }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    Promise.all(quarters.filter((item) => item.code !== quarter?.code).map(async (item) => [item.code, (await reconciliationApi.list(item.code, controller.signal, purpose)).reconciliations] as const))
      .then((entries) => { if (!controller.signal.aborted) setRowsByQuarter(Object.fromEntries(entries)); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "无法读取历史季度数据"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [quarters, quarter?.code, purpose]);
  return { rowsByQuarter: { ...rowsByQuarter, ...(quarter ? { [quarter.code]: currentRows } : {}) }, loading, error };
}
