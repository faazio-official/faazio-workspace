"use client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AdminAlertBell } from "@/components/admin/AdminAlertBell";
import { DesktopAlertsToggle } from "@/components/admin/DesktopAlertsToggle";
import { AlertPermissionBanner } from "@/components/notifications/AlertPermissionBanner";
import { AlertStatusDot } from "@/components/notifications/AlertStatusDot";
import { NotificationPushBridge } from "@/components/notifications/NotificationPushBridge";
import {
  ArrowLeft,
  Bell,
  ChevronLeft,
  Command as CommandIcon,
  LogOut,
  Menu,
  PanelLeft,
} from "lucide-react";
import {
  activeNavHref,
  DISTRICT_ADMIN_NAV,
  navGuard,
  normalizeNavPath,
  SUPER_ADMIN_NAV,
} from "@/components/layout/nav";
import { MobileNavDrawer } from "@/components/layout/MobileNavDrawer";
import { SidebarNavGroupLabel, SidebarNavLink } from "@/components/layout/SidebarNavLink";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useSession } from "@/lib/hooks/useSession";
import { useConnectivityStore } from "@/lib/connectivityStore";
import {
  ACCOUNTING_BASIS_EVENT,
  fetchAccountingBasis,
  setAccountingBasis,
  signOutAll,
  type AccountingBasis,
} from "@/lib/api";
import { toast } from "sonner";
import { useDistricts, useNotifications } from "@/lib/api/hooks";
import { districtName, stateForDistrict } from "@/lib/api/reference";
import { RoleGate } from "@/components/layout/RoleGate";
import { FaazioWordmark } from "@/components/brand/FaazioWordmark";
import { ThemeMenu } from "@/components/layout/ThemeToggle";
import { ROLE_LABEL, canEnter, missingCapabilities } from "@/lib/auth/permissions";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";

export function AdminShell({
  scope,
  children,
}: {
  scope: "DISTRICT" | "SUPER";
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const session = useSession();
  const districts = useDistricts();
  const notifications = useNotifications();
  const unreadAlerts = scope === "SUPER" ? notifications.items.filter((n) => !n.readAt).length : 0;
  const router = useRouter();
  const pathname = usePathname();
  const guardNavigation = useConnectivityStore((s) => s.guardNavigation);

  const fullNav = scope === "DISTRICT" ? DISTRICT_ADMIN_NAV : SUPER_ADMIN_NAV;
  // 0179: a delegated admin sees only what they can use, and a deep link to anything else is
  // refused below rather than rendered empty.
  const nav = useMemo(
    () => fullNav.filter((item) => canEnter(session, item)),
    [fullNav, session],
  );
  const groups = useMemo(() => Array.from(new Set(nav.map((i) => i.group))), [nav]);
  const current = activeNavHref(pathname, nav);
  // A hub tab keeps its own capability, so a deep link to a route this grant does not cover
  // (e.g. Rider Payouts without `deliveryPayouts.read`) still renders the no-access state. An
  // either-of route (Zones → Dispatch) admits any one of its keys, so a dispatcher never sees
  // the no-access state on a page their grant opens.
  const route = navGuard(pathname, fullNav);
  const deniedItem = route && !canEnter(session, route) ? route : null;
  const closeMobileNav = useCallback(() => setMobileNav(false), []);
  const canManageBasis = scope === "SUPER" && session?.role === "SUPER_ADMIN";
  const [accountingBasis, setAccountingBasisState] = useState<AccountingBasis | null>(null);

  useEffect(() => {
    if (!canManageBasis) return;
    let cancelled = false;
    fetchAccountingBasis()
      .then((basis) => {
        if (!cancelled) setAccountingBasisState(basis);
      })
      .catch(() => {
        if (!cancelled) setAccountingBasisState("FILING");
      });
    return () => {
      cancelled = true;
    };
  }, [canManageBasis]);

  const toggleAccountingBasis = useCallback(async () => {
    if (!canManageBasis) return;
    const next: AccountingBasis = accountingBasis === "INTERNAL" ? "FILING" : "INTERNAL";
    try {
      await setAccountingBasis(next);
      setAccountingBasisState(next);
      toast.success("Basis updated.");
      window.dispatchEvent(new CustomEvent(ACCOUNTING_BASIS_EVENT, { detail: next }));
    } catch {
      // Owner-only action: non-owners and offline writes show no toast.
    }
  }, [accountingBasis, canManageBasis]);

  useEffect(() => {
    if (session?.mustChange && session.role !== "SUPER_ADMIN" && pathname !== "/security") {
      router.replace("/security");
    }
  }, [pathname, router, session?.mustChange, session?.role]);

  useEffect(() => {
    setMobileNav(false);
  }, [pathname]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        void toggleAccountingBasis();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleAccountingBasis]);

  return (
    <RoleGate
      allow={
        scope === "DISTRICT"
          ? [
              "DISTRICT_ADMIN",
              "DISTRICT_SUB_ADMIN",
              "ZONAL_ADMIN",
              "ZONAL_SUB_ADMIN",
              "JILLA_ADMIN",
              "JILLA_SUB_ADMIN",
              "SUPER_ADMIN",
              "SUPER_SUB_ADMIN",
              "SUPER_ZONAL_ADMIN",
            ]
          : ["SUPER_ADMIN", "SUPER_SUB_ADMIN", "SUPER_ZONAL_ADMIN"]
      }
    >
      <div className="flex min-h-screen bg-background lg:h-screen lg:overflow-hidden">
        <NotificationPushBridge scope="admin" />
        <aside
          className={cn(
            "hidden h-screen min-h-0 shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground lg:flex",
            collapsed ? "w-16" : "w-60",
          )}
        >
          <div className="flex h-14 items-center gap-2 border-b border-sidebar-border px-3">
            {!collapsed ? (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <div className="min-w-0">
                  <FaazioWordmark className="brand-wordmark text-primary" />
                  <p className="truncate text-[11px] text-sidebar-muted">
                    {scope === "DISTRICT" ? "District console" : "Global console"}
                  </p>
                </div>
                <ComponentHelp helpKey="shell:admin-nav" label="About admin navigation" />
              </div>
            ) : null}
          </div>

          <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-4">
            {groups.map((group) => (
              <div key={group} className="mb-5">
                <SidebarNavGroupLabel collapsed={collapsed}>{group}</SidebarNavGroupLabel>
                {nav
                  .filter((i) => i.group === group)
                  .map((item) => {
                    const isAccountings = item.to === "/admin/super/accountings";
                    return (
                      <SidebarNavLink
                        key={item.to}
                        item={item}
                        active={normalizeNavPath(item.to) === current}
                        collapsed={collapsed}
                        indicator={
                          isAccountings && scope === "SUPER"
                            ? accountingBasis === "INTERNAL"
                              ? "green"
                              : "grey"
                            : null
                        }
                        onLongPress={
                          isAccountings && canManageBasis ? () => void toggleAccountingBasis() : undefined
                        }
                      />
                    );
                  })}
              </div>
            ))}
          </nav>

          <div className="border-t border-sidebar-border p-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start gap-2 text-sidebar-muted hover:bg-sidebar-active hover:text-sidebar-foreground"
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? <PanelLeft className="size-4" /> : <ChevronLeft className="size-4" />}
              {!collapsed ? "Collapse" : null}
            </Button>
          </div>
        </aside>

        <MobileNavDrawer
          open={mobileNav}
          onClose={closeMobileNav}
          nav={nav}
          pathname={pathname}
          scope={scope}
          session={session}
          scopeLabel={scope === "DISTRICT" ? "District console" : "Global console"}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex min-h-14 flex-wrap items-center gap-2 border-b border-border bg-card/95 px-3 py-1.5 backdrop-blur sm:gap-3 sm:px-4 lg:static lg:h-14 lg:flex-nowrap lg:py-0">
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 lg:hidden"
              aria-label="Open menu"
              aria-controls="mobile-nav-drawer"
              aria-expanded={mobileNav}
              onClick={() => setMobileNav(true)}
            >
              <Menu className="size-4" />
            </Button>
            <span className="order-last inline-flex min-h-[44px] min-w-0 w-full flex-none items-center gap-2 overflow-hidden rounded-lg border border-border bg-secondary px-2 py-1 text-[11px] font-medium text-foreground/70 lg:order-none lg:min-h-0 lg:w-auto lg:flex-1">
              <span className="min-w-0 truncate leading-tight">
                {scope === "DISTRICT"
                  ? session?.districtCode
                    ? `${session.districtCode} · ${districtName(districts, session.districtCode)} · ${stateForDistrict(districts, session.districtCode)}`
                    : session?.stateCode
                      ? `STATE · ${session.stateCode}`
                      : "DISTRICT"
                  : "GLOBAL · All districts"}
              </span>
            </span>
            {scope === "DISTRICT" && session?.role === "SUPER_ADMIN" ? (
              <Link
                href="/admin/super"
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-2 rounded-lg border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground sm:min-h-0 sm:min-w-0"
                aria-label="Return to super admin console"
              >
                <ArrowLeft className="size-4 shrink-0" />
                <span className="hidden sm:inline">Return to super admin</span>
              </Link>
            ) : null}
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 gap-2 text-muted-foreground"
                aria-label="Search"
                onClick={() => setPaletteOpen(true)}
              >
                <CommandIcon className="size-4" />
                <span className="hidden sm:inline">Search</span>
                <kbd className="num ml-1 hidden rounded-md border border-border px-1 text-[11px] sm:inline">
                  ⌘K
                </kbd>
              </Button>
            </div>
            <div className="ml-auto flex items-center gap-1">
              <DesktopAlertsToggle />
              <ThemeMenu />
              <Button
                variant="ghost"
                size="icon"
                aria-label={unreadAlerts > 0 ? `Notifications, ${unreadAlerts} unread` : "Notifications"}
                className="relative"
                onClick={() =>
                  router.push(scope === "DISTRICT" ? "/admin/district/notifications" : "/admin/super/notifications")
                }
              >
                <Bell className="size-4" />
                <AlertStatusDot />
                {unreadAlerts > 0 ? (
                  <span className="num absolute -right-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-destructive-foreground">
                    {unreadAlerts > 99 ? "99+" : unreadAlerts}
                  </span>
                ) : null}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="gap-2">
                    <span className="flex size-6 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
                      {(session?.name ?? "A").slice(0, 1)}
                    </span>
                    <span className="hidden text-[13px] sm:inline">{session?.name}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">
                    {session ? ROLE_LABEL[session.role] : ""} · {session?.email}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => {
                      // An admin console signs the browser out of everything: the saved seller
                      // accounts belong to the seller switcher, never to an admin session.
                      void signOutAll().finally(() => router.push("/login"));
                    }}
                  >
                    <LogOut className="size-4" /> Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>
          <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 lg:min-h-0 lg:overflow-y-auto lg:px-6">
            <AlertPermissionBanner className="mx-0" />
            <AdminAlertBell />
            {deniedItem ? (
              <NoAccess
                item={deniedItem.label}
                guard={deniedItem}
                isSuperAdmin={session?.role === "SUPER_ADMIN"}
                home={scope === "DISTRICT" ? "/admin/district" : "/admin/super"}
              />
            ) : (
              children
            )}
          </main>
        </div>
      </div>

      <CommandDialog open={paletteOpen} onOpenChange={setPaletteOpen}>
        <CommandInput placeholder="Jump to a page…" />
        <CommandList>
          <CommandEmpty>No matching page.</CommandEmpty>
          <CommandGroup heading="Pages">
            {nav.map((item) => (
              <CommandItem
                key={item.to}
                value={item.label}
                onSelect={() => {
                  setPaletteOpen(false);
                  const to = item.to;
                  if (guardNavigation(to)) router.push(to);
                }}
              >
                <item.icon className="size-4" />
                {item.label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </RoleGate>
  );
}

/** Shown when a signed-in admin opens a page their grant does not include. */
function NoAccess({
  item,
  guard,
  isSuperAdmin,
  home,
}: {
  item: string;
  guard: { capability?: Parameters<typeof missingCapabilities>[0]["capability"]; anyOf?: Parameters<typeof missingCapabilities>[0]["anyOf"] };
  isSuperAdmin: boolean;
  home: string;
}) {
  const missing = missingCapabilities(guard);
  const eitherOf = !guard.capability && missing.length > 1;
  const granter = isSuperAdmin
    ? "the Super Admin account itself"
    : "your district admin (or the Super Admin) from Team & Access";
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <ShieldAlert className="mx-auto size-7 text-muted-foreground" />
      <h1 className="mt-3 text-[15px] font-semibold">No access to {item}</h1>
      <p className="mt-1 text-[13px] text-muted-foreground">
        Your permissions do not include this page. Ask {granter} to grant{" "}
        {eitherOf ? "any one of" : ""} the missing capability:
      </p>
      {missing.length > 0 ? (
        <ul className="mt-2 flex flex-wrap justify-center gap-1.5">
          {missing.map((cap) => (
            <li
              key={cap}
              className="rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-foreground"
            >
              {cap}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[12px] text-muted-foreground">This page has no capability rule assigned.</p>
      )}
      <Button asChild size="sm" variant="outline" className="mt-4">
        <Link href={home}>Back to overview</Link>
      </Button>
    </div>
  );
}
