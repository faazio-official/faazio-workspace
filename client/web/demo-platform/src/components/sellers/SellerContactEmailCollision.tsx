"use client";
// Live cross-role guard for a seller's contact email: the address must be free across every portal
// login (any admin tier or another seller), every active district-admin roster row (a pending invite
// has no login yet) and every other seller account — the same three lookups the gateway runs inside
// the update transaction before answering 409 email_belongs_to_other_role.
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ROLE_LABEL } from "@/lib/auth/permissions";
import { contactEmailCollision, type ContactEmailCollision } from "@/lib/api";
import type { DelegatedAdmin } from "@/lib/api/hierarchy";
import type { DistrictAdmin, PortalCredential, Role, SellerRecord } from "@/data/types";

/** One account that already owns the typed email: its role, display name and row id. */
export interface EmailCollision {
  role: string;
  name: string;
  id: string;
}

/** The role's console label, worded the same as the sidebar's role names. */
export function collisionRoleLabel(role: string): string {
  const label = ROLE_LABEL[role as Role];
  if (label) return label;
  const cleaned = role.replace(/_/g, " ").toLowerCase();
  return cleaned ? cleaned.replace(/\b\w/g, (c) => c.toUpperCase()) : "another account";
}

/** The gateway's 409 envelope as an EmailCollision, or null for any other failure. */
export function collisionFromError(err: unknown): EmailCollision | null {
  const clash: ContactEmailCollision | null = contactEmailCollision(err);
  if (!clash) return null;
  return { role: clash.role, name: clash.name, id: clash.id };
}

/** Which loaded account already owns `email`, excluding this seller's own login and row. */
export function findContactEmailOwner(
  email: string,
  sellerId: string,
  sources: {
    credentials: PortalCredential[];
    admins: DelegatedAdmin[];
    districtAdmins: DistrictAdmin[];
    sellers: SellerRecord[];
  },
): EmailCollision | null {
  const value = email.trim().toLowerCase();
  if (!value) return null;

  // 1. Any live portal login whose seller_id is not this seller (admins + other sellers).
  const login = sources.credentials.find(
    (c) =>
      c.email.trim().toLowerCase() === value &&
      (c.sellerId ?? "") !== sellerId &&
      !c.deletedAt,
  );
  if (login) {
    return {
      role: login.subRole ? "SELLER" : login.role,
      name: login.name || login.email,
      id: login.id,
    };
  }

  // 2. A district-admin roster row that has no login yet (a pending invite).
  const roster = sources.districtAdmins.find(
    (a) => a.active && a.email.trim().toLowerCase() === value,
  );
  if (roster) {
    return {
      role: "DISTRICT_ADMIN",
      name: roster.name || roster.email,
      id: roster.adminId,
    };
  }

  // 3. Another seller account: its contact email as the credentials board joins it, then the
  //    loaded seller roster.
  const joined = sources.credentials.find(
    (c) =>
      (c.sellerId ?? "") !== sellerId &&
      (c.contactEmail ?? "").trim().toLowerCase() === value,
  );
  if (joined?.sellerId) {
    return {
      role: "SELLER",
      name: joined.shopName || joined.ownerName || joined.name || joined.contactEmail || "",
      id: joined.sellerId,
    };
  }
  const seller = sources.sellers.find(
    (s) =>
      s.sellerId !== sellerId &&
      (s.contactEmail ?? "").trim().toLowerCase() === value,
  );
  if (seller) {
    return {
      role: "SELLER",
      name: seller.shopName || seller.ownerName || seller.contactEmail || "",
      id: seller.sellerId,
    };
  }
  return null;
}

/** The inline warning card beneath the Contact email field: role badge, owner, one line, one link. */
export function SellerContactEmailWarning({ conflict }: { conflict: EmailCollision }) {
  const role = collisionRoleLabel(conflict.role);
  const name = conflict.name.trim();
  const isSeller = conflict.role === "SELLER";
  const href = isSeller
    ? conflict.id
      ? `/admin/super/sellers/${encodeURIComponent(conflict.id)}`
      : "/admin/super/sellers"
    : "/admin/super/hierarchy";
  return (
    <div className="rounded-md border border-warning/40 bg-warning/10 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="border-warning/50 bg-transparent text-[11px]">
          {role}
        </Badge>
        {name ? <span className="text-[13px] font-semibold">{name}</span> : null}
      </div>
      <p className="mt-1 text-[12px] text-muted-foreground">
        Already belongs to {role}
        {name ? ` (${name})` : ""}. Use a unique email for this seller.
      </p>
      <Link
        href={href}
        className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
      >
        {isSeller ? "View seller" : "Open in Team & Access"}
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}
