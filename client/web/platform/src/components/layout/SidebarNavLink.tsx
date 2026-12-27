"use client";
import { useRef } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { NavItem } from "@/components/layout/nav";

/**
 * Shared left-sidebar row: quiet label + icon at rest, raised white pill with a
 * tinted icon when active. Used by the seller console, admin consoles, and the
 * admin mobile drawer so the portal's shell reads the same everywhere.
 */
export function SidebarNavLink({
  item,
  active,
  collapsed = false,
  onNavigate,
  className,
  indicator,
  onLongPress,
}: {
  item: NavItem;
  active: boolean;
  collapsed?: boolean;
  onNavigate?: () => void;
  className?: string;
  indicator?: "green" | "grey" | null | undefined;
  onLongPress?: (() => void) | undefined;
}) {
  const Icon = item.icon;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  function startPress() {
    if (!onLongPress) return;
    longPressed.current = false;
    clearPress();
    timer.current = setTimeout(() => {
      longPressed.current = true;
      onLongPress();
    }, 500);
  }

  function clearPress() {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }

  return (
    <Link
      href={item.to}
      onPointerDown={startPress}
      onPointerUp={clearPress}
      onPointerLeave={clearPress}
      onPointerCancel={clearPress}
      onClick={(event) => {
        if (longPressed.current) {
          longPressed.current = false;
          event.preventDefault();
          return;
        }
        onNavigate?.();
      }}
      aria-current={active ? "page" : undefined}
      className={cn(
        "focus-ringed group mb-1 flex min-h-[44px] items-center gap-3 rounded-lg border px-3 py-2.5 text-[14px] leading-snug transition-colors",
        active
          ? "border-sidebar-border bg-sidebar-active font-medium text-sidebar-foreground"
          : "border-transparent text-sidebar-muted hover:bg-sidebar-active/60 hover:text-sidebar-foreground",
        collapsed ? "justify-center px-2" : null,
        className,
      )}
    >
      <Icon
        className={cn(
          "size-4 shrink-0",
          active
            ? "text-primary"
            : "text-sidebar-muted group-hover:text-sidebar-foreground",
        )}
      />
      {collapsed ? null : indicator ? (
        <span
          aria-hidden
          data-basis-indicator={indicator === "green" ? "INTERNAL" : "FILING"}
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            indicator === "green" ? "bg-emerald-500" : "bg-muted-foreground/50",
          )}
        />
      ) : null}
      {collapsed ? null : <span className="min-w-0 flex-1 whitespace-normal">{item.label}</span>}
    </Link>
  );
}

/** Section heading above a nav group (e.g. Usage, Billing & referrals). */
export function SidebarNavGroupLabel({
  children,
  collapsed = false,
}: {
  children: string;
  collapsed?: boolean;
}) {
  if (collapsed) return null;
  return (
    <p className="px-3 pb-1.5 text-[11px] font-medium text-sidebar-muted">{children}</p>
  );
}
