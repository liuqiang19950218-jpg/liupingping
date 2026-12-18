"use client";

import { useEffect, useRef } from "react";

/** Measure rendered key columns, including user resizing and hidden columns. */
export function useDesktopStickyTable() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const desktop = window.matchMedia("(min-width: 761px)");
    let frame = 0;
    const measure = () => {
      if (!desktop.matches) return;
      let left = 0;
      for (const [selector, variable] of [
        [".sticky-index", "--pc-index-left"],
        [".sticky-account", "--pc-account-left"],
        [".sticky-customer", "--pc-customer-left"],
      ]) {
        host.style.setProperty(variable, `${left}px`);
        const cell = host.querySelector<HTMLElement>(`thead th${selector}`);
        if (cell) left += cell.getBoundingClientRect().width;
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(schedule);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(host);
      host.querySelectorAll("thead th").forEach((cell) => sizes.observe(cell));
      schedule();
    };
    const columns = new MutationObserver(observe);
    columns.observe(host, { childList: true, subtree: true });
    desktop.addEventListener("change", schedule);
    observe();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      columns.disconnect();
      desktop.removeEventListener("change", schedule);
    };
  });
  return ref;
}
