"use client";
// The seller account switcher. One trigger (the shop block in every seller header) opens a compact
// account list: desktop gets an anchored popover, phones get a bottom sheet — same rows, no copy.
//
// Tokens are never here: each saved account lives in its own HttpOnly cookie slot, and this only
// shows the display metadata the console cached (slot 0..4). See src/lib/portal/accountSlots.ts.
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronsUpDown, LogOut, Plus } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { signOutAll } from "@/lib/api";
import { usePortalStore } from "@/lib/api/store";
import { useSession } from "@/lib/hooks/useSession";
import {
  MAX_ACCOUNTS,
  activeAccountSlot,
  healActiveAccountCard,
  readAccounts,
  switchAccount,
  type SavedAccount,
} from "@/lib/portal/accountSlots";
import { Sheet } from "./kit";
import { useIsDesktop } from "./useIsDesktop";

/** First 2 initials of a shop name (the same monogram the header avatar uses). */
const initialsFor = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "S";

function AccountRow({
  account,
  active,
  onSwitch,
}: {
  account: SavedAccount;
  active: boolean;
  onSwitch: (slot: number) => void;
}) {
  const title = account.shopName || account.email || `Account ${account.slot + 1}`;
  const subtitle = [account.ownerName, account.phone || account.email].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={() => onSwitch(account.slot)}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex min-h-11 w-full items-center gap-2 rounded-md px-1.5 py-2 text-left transition-colors hover:bg-muted/60",
        active && "bg-muted/40",
      )}
    >
      <span
        aria-hidden
        className="grid size-8 shrink-0 place-items-center rounded-full bg-info text-[11px] font-bold text-primary-foreground"
      >
        {initialsFor(title)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-medium">{title}</span>
          {account.sector ? (
            <span className="shrink-0 rounded bg-muted px-1 py-px text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {account.sector}
            </span>
          ) : null}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">{subtitle || "—"}</span>
      </span>
      {account.expired ? (
        <span className="shrink-0 rounded bg-warning/15 px-1.5 py-px text-[9px] font-bold uppercase text-warning">
          Expired
        </span>
      ) : active ? (
        <Check aria-label="Active account" className="size-4 shrink-0 text-success" />
      ) : null}
    </button>
  );
}

export function StoreSwitcher({
  caption,
  children,
  align = "start",
  className,
  showChevron = true,
}: {
  /** Optional small uppercase label stacked above the shop name. */
  caption?: ReactNode;
  /** The shop name block rendered inside the trigger. */
  children: ReactNode;
  align?: "start" | "end";
  /** Trigger overrides (the profile-card variant keeps just the avatar). */
  className?: string;
  showChevron?: boolean;
}) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<SavedAccount[]>([]);

  // Re-read on open, reconciling the active slot's card first: the live shop list and the session
  // are the authority for its name and sector, so a card that another account's read stamped is
  // overwritten (or dropped) before the rows are shown — never trusted as it sits in localStorage.
  useEffect(() => {
    if (!open) return;
    const state = usePortalStore.getState();
    healActiveAccountCard({
      slot: activeAccountSlot(),
      sellerId: state.session?.sellerId ?? "",
      stores: state.sellerStores,
      storesLoaded: state.sellerStoresLoaded,
      activeStoreId: state.activeStoreId,
    });
    setAccounts(readAccounts());
  }, [open]);

  const activeSlot = activeAccountSlot();
  // A session from before the switcher shipped has no card yet: fall back to the live session so the
  // list is never empty while somebody is signed in. Without a recorded slot there is nothing to
  // switch to, so no row is invented: a fabricated slot 0 row would switch the console onto whichever
  // seller owns slot 0's cookies.
  const rows = useMemo<SavedAccount[]>(() => {
    if (accounts.length > 0) return accounts;
    if (!session || activeSlot === null) return [];
    return [
      {
        slot: activeSlot,
        accountId: session.accountId,
        sellerId: session.sellerId ?? "",
        shopName: session.name,
        ownerName: "",
        email: session.email,
        phone: "",
        sector: "",
      },
    ];
  }, [accounts, activeSlot, session]);

  const switchTo = (slot: number) => {
    setOpen(false);
    if (slot === activeSlot) return;
    void switchAccount(slot);
  };

  const logOutAll = () => {
    setOpen(false);
    void signOutAll().finally(() => {
      window.location.assign("/login");
    });
  };

  const rowsList = (
    <div className="flex flex-col gap-0.5">
      {rows.map((account) => (
        <AccountRow
          key={account.slot}
          account={account}
          active={account.slot === activeSlot}
          onSwitch={switchTo}
        />
      ))}
    </div>
  );

  // On phones these two actions sit in the sheet's own footer, so "Add account" is never the last row
  // that ends up behind the floating bottom nav.
  const actions = (
    <div className="flex flex-col gap-1">
      {rows.length < MAX_ACCOUNTS ? (
        <Link
          href="/login?mode=add"
          onClick={() => setOpen(false)}
          className="flex min-h-11 w-full items-center gap-2 rounded-md px-1.5 py-2 text-[13px] font-medium transition-colors hover:bg-muted/60"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full border border-dashed border-border">
            <Plus className="size-4" />
          </span>
          Add account
        </Link>
      ) : null}
      {rows.length > 1 ? (
        <button
          type="button"
          onClick={logOutAll}
          className="flex min-h-11 w-full items-center gap-2 rounded-md px-1.5 py-2 text-[13px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full">
            <LogOut className="size-4" />
          </span>
          Log out all accounts
        </button>
      ) : null}
    </div>
  );

  // Desktop keeps one popover with the rows and the actions stacked inside it.
  const list = (
    <div className="flex flex-col">
      {rowsList}
      <div className="mt-1 border-t border-border pt-1">{actions}</div>
    </div>
  );

  const desktop = useIsDesktop();

  const trigger = (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1 rounded-md text-left outline-none hover:bg-muted/40 focus-visible:ring-1 focus-visible:ring-ring",
        className,
      )}
    >
      <span className="min-w-0 flex-1">
        {caption && (
          <span className="block text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
            {caption}
          </span>
        )}
        {children}
      </span>
      {showChevron ? (
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      ) : null}
    </button>
  );

  return (
    <>
      {desktop ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverAnchor asChild>{trigger}</PopoverAnchor>
          <PopoverContent
            align={align}
            sideOffset={6}
            className="w-[280px] p-1"
            aria-label="Accounts"
          >
            {list}
          </PopoverContent>
        </Popover>
      ) : (
        trigger
      )}
      {!desktop ? (
        <Sheet
          open={open}
          onClose={() => setOpen(false)}
          title={rows.length > 1 ? `Accounts · ${rows.length}/${MAX_ACCOUNTS}` : "Accounts"}
          footer={actions}
        >
          {rowsList}
        </Sheet>
      ) : null}
    </>
  );
}
