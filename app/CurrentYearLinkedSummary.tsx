"use client";

import { useEffect, useState } from "react";
import { formatCents, useDashboardData } from "./dashboard-postgres-data";
import { reconciliationApi, type CockpitSummary } from "../lib/api/reconciliation-api";

export function CurrentYearLinkedSummary() {
  const { quarter } = useDashboardData();
  const [snapshot, setSnapshot] = useState<CockpitSummary | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener("reconciliation-dashboard-updated", refresh);
    return () => window.removeEventListener("reconciliation-dashboard-updated", refresh);
  }, []);
  useEffect(() => {
    if (!quarter?.code) return;
    const controller = new AbortController();
    reconciliationApi.getCockpitSummary(quarter.code, { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" }, controller.signal)
      .then((value) => { if (!controller.signal.aborted) { setSnapshot(value); setError(""); } })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "全区域汇总读取失败"); });
    return () => controller.abort();
  }, [quarter?.code, revision]);
  if (error) return <section className="current-year-linked-summary dashboard-data-error" role="alert">季度看板数据读取失败：{error}</section>;
  if (!snapshot || snapshot.quarter !== quarter?.code) return <section className="current-year-linked-summary" aria-busy="true"><span>正在读取 PostgreSQL 全区域季度数据…</span></section>;
  const { clear, unclear, rate, total, unsettledDifferenceAmount } = snapshot.metrics;
  const unresolved = BigInt(Math.round(unsettledDifferenceAmount * 100));
  return (
    <section className="current-year-linked-summary">
      <div className="summary-intro">
        <p>{quarter?.label ?? "当前季度"} 数据</p>
        <h2>本季度数据概览</h2>
        <span>已对清 {clear} 家，未对清 {unclear} 家；数据按当前季度 API 实时汇总。</span>
      </div>
      <article className="summary-metric customer-metric">
        <i aria-hidden="true">♙</i><div><small>客户数（已排除未对账）</small><b>{total}</b><em>↑ 数据持续汇总</em></div><span className="mini-bars" aria-hidden="true"><u/><u/><u/><u/><u/></span>
      </article>
      <article className="summary-metric rate-metric">
        <i aria-hidden="true">✓</i><div><small>对账率（已排除未对账）</small><b>{rate.toFixed(1)}%</b><em>↑ 本季度对账进展</em></div><span className="mini-line" aria-hidden="true" />
      </article>
      <article className="summary-metric amount-metric">
        <i aria-hidden="true">¥</i><div><small>未对账金额（万元）</small><b>{formatCents(unresolved / 10000n, 1)}</b><em>需持续跟进</em></div><span className="mini-bars" aria-hidden="true"><u/><u/><u/><u/><u/></span>
      </article>
    </section>
  );
}
