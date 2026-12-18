"use client";
// Super Admin hub tab strip. Each hub (Insights, Orders, Sellers, Riders, Items to Review,
// Categories, Customers, Offers & Ads, App Look, Payouts, Fees & Tax, Setup) keeps its old
// routes alive as tabs here, so the sidebar stays 14 plain-English entries and every deep
// link (`?productId=`, `?dishId=`, `?email=&role=&district=`) still opens its own page.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { can } from "@/lib/auth/permissions";
import { normalizeNavPath, SUPER_HUBS, type SuperHubKey, type SuperHubTab } from "@/components/layout/nav";
import { useSession } from "@/lib/hooks/useSession";

/** Widened copy of the hub table: a union of literal tuples cannot be filtered directly. */
const HUB_TABS: Record<SuperHubKey, readonly SuperHubTab[]> = SUPER_HUBS;

export function SuperHubTabs({ hub, className }: { hub: SuperHubKey; className?: string }) {
  const session = useSession();
  const pathname = usePathname();
  const current = normalizeNavPath(pathname);
  const tabs = HUB_TABS[hub].filter((tab) => !tab.capability || can(session, tab.capability));
  if (tabs.length === 0) return null;

  return (
    <div className={cn("-mx-1 overflow-x-auto border-b border-border", className)}>
      <div role="tablist" aria-label="Section" className="flex min-w-max items-center gap-1 px-1 pb-2">
        {tabs.map((tab) => {
          const href = normalizeNavPath(tab.to);
          const active = current === href || current.startsWith(`${href}/`);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.to}
              href={tab.to}
              role="tab"
              aria-selected={active}
              className={cn(
                "focus-ringed flex h-[36px] items-center gap-1.5 rounded-lg border px-3 text-[13px] transition-colors",
                active
                  ? "border-sidebar-border bg-secondary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
              )}
            >
              <Icon
                className={cn("size-3.5 shrink-0", active ? "text-primary" : "text-muted-foreground")}
                aria-hidden
              />
              <span className="whitespace-nowrap">{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
