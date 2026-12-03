"use client";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { CapabilityMeta, DelegableRole, HierarchyCatalog } from "@/lib/api/hierarchy";
import { cn } from "@/lib/utils";

interface Props {
  catalog: HierarchyCatalog;
  role: DelegableRole;
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}

const GROUP_LABEL: Record<string, string> = {
  ads: "Ads",
  alerts: "Alerts",
  analytics: "Analytics",
  appConfig: "App config",
  approvals: "Approvals",
  audit: "Audit",
  blood: "Blood bank",
  catalog: "Catalog",
  categories: "Categories",
  checkout: "Checkout",
  content: "Content",
  coverage: "Coverage",
  customers: "Customers",
  delivery: "Delivery",
  deliveryPayouts: "Delivery payouts",
  districtAdmins: "District admins",
  districts: "Districts",
  enquiries: "Seller enquiries",
  festival: "Festival",
  hierarchy: "Hierarchy",
  notifications: "Notifications",
  orders: "Orders",
  payouts: "Payouts",
  portalUsers: "Portal users",
  pricing: "Pricing",
  productViews: "Product views",
  promo: "Promotions",
  reco: "Recommendations",
  reports: "Reports",
  reviews: "Reviews",
  rewards: "Rewards",
  riders: "Delivery partners",
  sdui: "App layout",
  sellerDrafts: "Sell-with-us drafts",
  sellers: "Sellers",
  stateAdmins: "State admins",
  support: "Support",
  tax: "Tax",
  weather: "Weather",
};

function groupOf(key: string) {
  const prefix = key.split(".")[0] ?? key;
  return GROUP_LABEL[prefix] ?? prefix;
}

/**
 * The grant editor: every capability the role can be given, grouped by area. Role baselines are
 * shown ticked-and-locked so an owner sees the effective set, not just the extra grant. Owner-only
 * capabilities are visible but never tickable (the gateway rejects them regardless).
 */
export function CapabilityMatrix({ catalog, role, value, onChange, disabled }: Props) {
  const [query, setQuery] = useState("");
  const baseline = useMemo(() => new Set(catalog.baselines[role] ?? []), [catalog.baselines, role]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = catalog.capabilities.filter((c) => {
      if (!q) return true;
      return (
        c.label.toLowerCase().includes(q) ||
        c.key.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
      );
    });
    const map = new Map<string, CapabilityMeta[]>();
    for (const c of matched) {
      const group = groupOf(c.key);
      map.set(group, [...(map.get(group) ?? []), c]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [catalog.capabilities, query]);

  const selected = new Set(value);
  const toggle = (key: string, on: boolean) => {
    const next = new Set(value);
    if (on) next.add(key);
    else next.delete(key);
    onChange([...next]);
  };

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a permission"
          className="h-8 pl-8 text-[13px]"
          aria-label="Find a permission"
        />
      </div>

      <div className="max-h-[46vh] space-y-4 overflow-y-auto pr-1">
        {groups.length === 0 && (
          <p className="py-6 text-center text-[13px] text-muted-foreground">No permission matches.</p>
        )}
        {groups.map(([group, caps]) => {
          const grantable = caps.filter((c) => c.risk !== "owner-only");
          const allOn = grantable.length > 0 && grantable.every((c) => selected.has(c.key) || baseline.has(c.key));
          return (
            <section key={group} className="space-y-1.5">
              <header className="flex items-center justify-between gap-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {group}
                </h4>
                {grantable.length > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      const next = new Set(value);
                      for (const c of grantable) {
                        if (allOn) next.delete(c.key);
                        else next.add(c.key);
                      }
                      onChange([...next]);
                    }}
                    className="text-[11px] font-medium text-primary hover:underline disabled:opacity-50"
                  >
                    {allOn ? "Clear" : "All"}
                  </button>
                )}
              </header>
              <ul className="space-y-1">
                {caps.map((c) => {
                  const inherited = baseline.has(c.key);
                  const checked = inherited || selected.has(c.key);
                  const ownerOnly = c.risk === "owner-only";
                  return (
                    <li
                      key={c.key}
                      className={cn(
                        "flex items-start gap-2 rounded-md border border-transparent px-1.5 py-1",
                        checked && "border-border bg-muted/40",
                      )}
                    >
                      <Checkbox
                        id={`cap-${c.key}`}
                        checked={checked}
                        disabled={disabled || inherited || ownerOnly}
                        onCheckedChange={(on) => toggle(c.key, on === true)}
                        className="mt-0.5"
                      />
                      <label htmlFor={`cap-${c.key}`} className="min-w-0 flex-1 cursor-pointer">
                        <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                          {c.label}
                          {inherited && (
                            <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
                              role default
                            </span>
                          )}
                          {c.risk === "destructive" && (
                            <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                              high impact
                            </span>
                          )}
                          {ownerOnly && (
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              owner only
                            </span>
                          )}
                        </span>
                        <span className="block text-[11.5px] leading-snug text-muted-foreground">
                          {c.description}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
