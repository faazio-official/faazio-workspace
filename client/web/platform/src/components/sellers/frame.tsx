"use client";
// The single layout frame for every /seller/** page. It owns the sticky header and the bottom
// clearance math, so pages never guess `pb-*` offsets or build their own header/action bar.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PageHeader } from "./kit";

/**
 * Pinned primary actions for a seller page. Sits above the floating bottom navbar (and its
 * safe-area inset) on phones, and aligns with the content column on desktop.
 */
export function StickyActionBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "fixed z-40 flex w-full gap-2 border-t border-border bg-card px-3 pb-3 pt-3",
        "bottom-[calc(var(--seller-nav-gap)+var(--seller-nav-h)+env(safe-area-inset-bottom))]",
        "left-1/2 -translate-x-1/2 md:bottom-0 md:left-[calc(50%+7.5rem)] md:w-[min(1024px,calc(100vw-15rem))] md:max-w-[1024px]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Unified seller page wrapper: one sticky header (with an optional back button) and a body whose
 * bottom clearance is computed here — nav gap + nav height + breathing room + safe area + the
 * action bar when present. Any page that renders `actionBar` gets the extra 4.75rem automatically.
 */
export function SellerPageFrame({
  title,
  sub,
  right,
  back,
  actionBar,
  children,
  className,
}: {
  title: string;
  sub?: string;
  right?: ReactNode;
  /** true shows the back button; false hides it (tab roots); default keeps it. */
  back?: boolean;
  actionBar?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const hasActionBar = Boolean(actionBar);
  return (
    <div data-seller-frame="" className="flex min-h-full flex-col">
      <PageHeader title={title} sub={sub} right={right} back={back} />
      <div
        className={cn("flex-1 px-4 pt-3", className)}
        style={{
          paddingBottom: `calc(var(--seller-nav-gap) + var(--seller-nav-h) + 1.5rem + env(safe-area-inset-bottom)${
            hasActionBar ? " + 4.75rem" : ""
          })`,
        }}
      >
        {children}
      </div>
      {actionBar ? <StickyActionBar>{actionBar}</StickyActionBar> : null}
    </div>
  );
}
