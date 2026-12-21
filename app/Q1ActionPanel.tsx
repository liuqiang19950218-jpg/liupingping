"use client";

import "./dashboard-customer-lists.css";
import { canDrillCustomerList } from "../lib/dashboard-customer-lists";
import { useState } from "react";
import { useDashboardData } from "./dashboard-postgres-data";
import "./q1-action-panel.css";

type ActionItem = {
  id: string;
  region: string;
  customer: string;
  companyReceivable: string;
  cause: string;
  action: string;
};
const regionClass: Record<string, string> = {
  南京: "nanjing",
  南通: "nantong",
  扬州: "yangzhou",
  无锡: "wuxi",
  泰州: "taizhou",
};

function exportList(items: ActionItem[], quarterLabel: string) {
  const content = [
    ["区域", "客户", "公司应收金额", "核心原因", "下一步动作"],
    ...items.map((item) => [
      item.region,
      item.customer,
      item.companyReceivable,
      item.cause,
      item.action,
    ]),
  ]
    .map((row) =>
      row.map((value) => `"${value.replaceAll('"', '""')}"`).join(","),
    )
    .join("\n");
  const url = URL.createObjectURL(
    new Blob([`\ufeff${content}`], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${quarterLabel}-未对清客户重点行动清单.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

export function Q1ActionPanel({ isAdmin, ownRegions }: { isAdmin: boolean; ownRegions: string[] }) {
  const { quarter, customerLists, customerListsLoading: loading, customerListsError: error, selectQuarter } = useDashboardData();
  const [expandedCustomer, setExpandedCustomer] = useState<string | null>(null);
  const items: ActionItem[] = customerLists?.actions ?? [];
  const openCustomer = (item: ActionItem) => {
    if (!quarter || !canDrillCustomerList(isAdmin, ownRegions, item.region)) return;
    localStorage.setItem("reconciliation-detail-target", JSON.stringify({ customer: item.customer }));
    selectQuarter(quarter.code);
    window.dispatchEvent(new Event("reconciliation-open-current-detail"));
  };
  if (loading) return <section className="q1-actions" aria-busy="true">正在读取 PostgreSQL 季度数据…</section>;
  if (error) return <section className="q1-actions dashboard-data-error" role="alert">重点行动清单读取失败：{error}</section>;
  if (!customerLists) return <section className="q1-actions" aria-busy="true">正在读取 PostgreSQL 季度数据…</section>;
  return (
    <section className="q1-actions">
      <div className="action-heading">
        <div>
          <p>{quarter?.label ?? "当前季度"} 专项跟进</p>
          <h2>未对清客户重点行动清单</h2>
          <span>
            仅统计 {quarter?.label ?? "当前季度"} 是否对清明确为“未对清”的客户，全区域共 {items.length}{" "}
            家；金额口径为公司应收金额。
          </span>
        </div>
        <button
          type="button"
          className="export-button"
          onClick={() => exportList(items, quarter?.label ?? "当前季度")}
          disabled={!items.length}
        >
          ↓ 导出清单
        </button>
      </div>
      <div className="action-table">
        <table>
          <thead>
            <tr>
              <th>区域</th>
              <th>客户</th>
              <th>公司应收金额</th>
              <th>核心原因</th>
              <th>下一步动作</th>
            </tr>
          </thead>
          <tbody>
            {items.length ? (
              items.map((item) => (
                <tr key={`${item.region}-${item.customer}`}>
                  <td>
                    <span
                      className={`region-tag ${regionClass[item.region] ?? ""}`}
                    >
                      {item.region}
                    </span>
                  </td>
                  <td>{canDrillCustomerList(isAdmin, ownRegions, item.region) ? <button type="button" className="dashboard-customer-link" onClick={() => openCustomer(item)}>{item.customer}</button> : item.customer}</td>
                  <td>{item.companyReceivable}</td>
                  <td title={item.cause}>{item.cause}</td>
                  <td title={item.action}>{item.action}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={5}>
                  暂无 {quarter?.label ?? "当前季度"} 是否对清为“未对清”的客户数据。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="mobile-action-list" aria-label="未对清客户重点行动清单">
        {items.length ? items.map((item) => {
          const key = item.id;
          const expanded = expandedCustomer === key;
          return <article className="mobile-action-row" key={key}>
            <div className="mobile-action-summary"><strong>{canDrillCustomerList(isAdmin, ownRegions, item.region) ? <button type="button" className="dashboard-customer-link" onClick={() => openCustomer(item)}>{item.customer}</button> : item.customer}</strong><span>{item.region}</span><b>{item.companyReceivable}</b><button type="button" aria-expanded={expanded} onClick={() => setExpandedCustomer(expanded ? null : key)}>{expanded ? "收起详情⌃" : "展开详情⌄"}</button></div>
            {expanded ? <div className="mobile-action-details"><div className="mobile-action-detail-item"><b className="mobile-action-detail-label">核心原因</b><span className="mobile-action-detail-value">{item.cause}</span></div><div className="mobile-action-detail-item"><b className="mobile-action-detail-label">下一步动作</b><span className="mobile-action-detail-value">{item.action}</span></div></div> : null}
          </article>;
        }) : <p className="mobile-action-empty">暂无 {quarter?.label ?? "当前季度"} 是否对清为“未对清”的客户数据。</p>}
      </div>
    </section>
  );
}
