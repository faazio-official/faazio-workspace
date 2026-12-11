"use client";
// One breakpoint query for the seller console: ≥ 768px (`md`) is the sidebar + popover layout,
// below it is the phone layout with bottom sheets. Read after mount so the server and the first
// client render agree on the (closed) phone-only overlays.
import { useEffect, useState } from "react";

export function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(min-width: 768px)");
    const apply = () => setDesktop(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return desktop;
}
