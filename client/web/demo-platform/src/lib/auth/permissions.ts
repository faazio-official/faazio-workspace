import type { AuthUser, Role } from "@/data/types";
import { CAPABILITIES, type CapabilityKey } from "./capabilities.generated";

/**
 * The capability vocabulary is generated from the gateway registry
 * (server/gateway/internal/platform/auth/capabilities.json), which is the single source of truth.
 * Never hand-write a capability string here: a drift test fails the build when the two diverge.
 */
export type Capability = CapabilityKey;

export const CAPABILITY_KEYS: readonly Capability[] = CAPABILITIES.map((c) => c.key);

const CAPABILITY_LABEL = new Map(CAPABILITIES.map((c) => [c.key, c.label] as const));

export function capabilityLabel(key: string): string {
  return CAPABILITY_LABEL.get(key as Capability) ?? key;
}

/**
 * Whether the signed-in portal user holds a capability.
 *
 * The session's `capabilities` is the gateway's effective set (role baseline ∪ live grant, expired
 * grants dropped) — the client never reconstructs it from a role matrix. Trusting the server set is
 * what makes a grant apply to the UI the moment the session refreshes.
 */
export function can(user: Pick<AuthUser, "capabilities"> | null | undefined, capability: Capability): boolean {
  const caps = user?.capabilities;
  if (!caps) return false;
  return caps.includes("*") || caps.includes(capability);
}

/**
 * Whether a nav entry or page is reachable. A single `capability` is the ordinary key; `anyOf`
 * is the either-of guard a shared screen needs (Zones is the Map & Zones console on
 * `districts.read` *or* the Dispatch tab on `delivery.dispatch`, so neither grant locks anyone
 * out). Holding the single key or any one of the either-of keys grants access; no guard at all
 * means always reachable.
 */
export function canEnter(
  user: Pick<AuthUser, "capabilities"> | null | undefined,
  guard: { capability?: Capability | undefined; anyOf?: readonly Capability[] | undefined },
): boolean {
  if (guard.capability && can(user, guard.capability)) return true;
  if (guard.anyOf && guard.anyOf.length > 0) return guard.anyOf.some((key) => can(user, key));
  return !guard.capability;
}

/**
 * The capability keys a denied guard requires, for the shared No-access state. A single capability
 * is named exactly; an either-of guard lists every key that would open the page.
 */
export function missingCapabilities(guard: {
  capability?: Capability | undefined;
  anyOf?: readonly Capability[] | undefined;
}): Capability[] {
  if (guard.capability) return [guard.capability];
  if (guard.anyOf && guard.anyOf.length > 0) return [...guard.anyOf];
  return [];
}

export function homeFor(role: Role): string {
  if (role === "SELLER") return "/seller/orders";
  if (
    role === "DISTRICT_ADMIN" ||
    role === "DISTRICT_SUB_ADMIN" ||
    role === "ZONAL_ADMIN" ||
    role === "ZONAL_SUB_ADMIN" ||
    role === "JILLA_ADMIN" ||
    role === "JILLA_SUB_ADMIN"
  )
    return "/admin/district";
  return "/admin/super";
}

/**
 * Default landing route for the current console, used by error/not-found boundaries that render
 * outside the authenticated shell (where no role may be known). Mirrors `homeFor` per area so
 * "Go home" never dumps a seller on the public landing page.
 */
export function homeForPath(pathname: string): string {
  if (pathname === "/seller" || pathname.startsWith("/seller/")) return homeFor("SELLER");
  if (pathname === "/admin/district" || pathname.startsWith("/admin/district/"))
    return homeFor("DISTRICT_ADMIN");
  if (pathname === "/admin/super" || pathname.startsWith("/admin/super/")) return homeFor("SUPER_ADMIN");
  return "/";
}

export const ROLE_LABEL: Record<Role, string> = {
  SELLER: "Seller",
  DISTRICT_ADMIN: "District Admin",
  DISTRICT_SUB_ADMIN: "District Assistant",
  JILLA_ADMIN: "Jilla Admin",
  JILLA_SUB_ADMIN: "Jilla Assistant",
  ZONAL_ADMIN: "Zonal Admin",
  ZONAL_SUB_ADMIN: "Zonal Assistant",
  SUPER_ADMIN: "Super Admin",
  SUPER_SUB_ADMIN: "Super Assistant",
  SUPER_ZONAL_ADMIN: "Super Zonal Admin",
};
