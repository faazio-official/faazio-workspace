// Plain-English display dictionaries for portal enums. Raw database values stay in the API and
// in tooltips; an unknown key is humanised so a SCREAMING_SNAKE_CASE value never reaches a screen.

export type StatusTone = "neutral" | "success" | "warning" | "danger" | "info";

/** Payment mode labels. The enum value is kept in exports and tooltips. */
export const PAYMENT_MODE_LABEL: Record<string, string> = {
  UPI: "Paid online",
  COD_CASH: "Cash on delivery",
  COD_UPI: "COD via UPI",
};

/** Status labels shared by pills, tabs and badges across every portal. */
export const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "Active",
  APPROVED: "Approved",
  DELIVERED: "Delivered",
  PAID: "Paid",
  LIVE: "Live",
  HEALTHY: "All covered",
  READY: "Ready",
  FULFILLED: "Fulfilled",
  PUBLISHED: "Published",
  confirmed: "Confirmed",
  PENDING: "Pending",
  PENDING_INVITE: "Invite pending",
  PENDING_REVIEW: "Needs review",
  AWAITING_APPROVAL: "Awaiting approval",
  PROVISION_SKIPPED: "Login skipped",
  NO_LOGIN_YET: "No login yet",
  TEMP_PASSWORD: "Password reset pending",
  CHANGES_REQUESTED: "Sent back",
  REQUESTED: "Requested",
  AT_RISK: "Needs admins",
  UNASSIGNED: "Unassigned",
  MANUAL: "Manual",
  ON_HOLD: "On hold",
  APPLIED: "Applied",
  REUPLOAD_REQUESTED: "Re-upload asked",
  PROCESSING: "Processing",
  pending: "Pending",
  urgent: "Urgent",
  SCHEDULED: "Scheduled",
  NEW: "New",
  PACKED: "Packed",
  ASSIGNED: "Assigned",
  AUTOMATED: "Automated",
  SHIPPED: "Shipped",
  VERIFIED: "Verified",
  RECEIVED: "Received",
  QUOTED: "Quoted",
  INQUIRY: "Enquiry",
  CONTACTED: "Contacted",
  DRAFT: "Draft",
  ENDED: "Ended",
  DELISTED: "Delisted",
  completed: "Completed",
  normal: "Normal",
  SUSPENDED: "Suspended",
  PENDING_DELETION: "Deletion scheduled",
  BLACKLISTED: "Blacklisted",
  DELETED: "Deleted",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
  RETURNED: "Returned",
  rejected: "Rejected",
  cancelled: "Cancelled",
  critical: "Critical",
  ANDROID_SHELL: "Android app",
  IOS_SHELL: "iPhone app",
  // Approval queue values are lowercase camel/snake.
  approved: "Approved",
  rejected_approval: "Rejected",
  ROUTE_COMPLETE: "Route complete",
};

/** Tone for every status rendered by StatusPill. Kept alongside the label dictionary. */
export const STATUS_TONE: Record<string, StatusTone> = {
  ACTIVE: "success",
  APPROVED: "success",
  DELIVERED: "success",
  PAID: "success",
  LIVE: "success",
  HEALTHY: "success",
  READY: "success",
  FULFILLED: "success",
  PUBLISHED: "success",
  confirmed: "success",
  PENDING: "warning",
  PENDING_INVITE: "warning",
  PENDING_REVIEW: "warning",
  AWAITING_APPROVAL: "warning",
  PROVISION_SKIPPED: "warning",
  NO_LOGIN_YET: "warning",
  TEMP_PASSWORD: "warning",
  CHANGES_REQUESTED: "warning",
  REQUESTED: "warning",
  AT_RISK: "warning",
  UNASSIGNED: "warning",
  MANUAL: "warning",
  ON_HOLD: "warning",
  APPLIED: "warning",
  REUPLOAD_REQUESTED: "warning",
  PROCESSING: "warning",
  pending: "warning",
  urgent: "warning",
  SCHEDULED: "info",
  NEW: "info",
  PACKED: "info",
  ASSIGNED: "info",
  AUTOMATED: "info",
  SHIPPED: "info",
  VERIFIED: "info",
  RECEIVED: "info",
  QUOTED: "info",
  INQUIRY: "info",
  CONTACTED: "info",
  DRAFT: "neutral",
  ENDED: "neutral",
  DELISTED: "neutral",
  completed: "neutral",
  normal: "neutral",
  SUSPENDED: "danger",
  PENDING_DELETION: "danger",
  BLACKLISTED: "danger",
  DELETED: "danger",
  REJECTED: "danger",
  CANCELLED: "danger",
  RETURNED: "danger",
  rejected: "danger",
  cancelled: "danger",
  critical: "danger",
  ROUTE_COMPLETE: "success",
};

/** The one label for the main app header row. */
export const APP_HEADER_LABEL = "Main app header";

/** Shared review tabs for Food dishes and product groups. */
export const ITEM_REVIEW_TABS: readonly { id: string; label: string }[] = [
  { id: "PENDING_REVIEW", label: "Pending review" },
  { id: "CHANGES_REQUESTED", label: "Sent back" },
  { id: "ACTIVE", label: "Live" },
  { id: "REJECTED", label: "Rejected" },
  { id: "DELISTED", label: "Delisted" },
  { id: "TRASH", label: "Deleted" },
  { id: "ALL", label: "All" },
];

function humanizeKey(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Looks up a human label and never returns a raw SCREAMING_SNAKE_CASE key. An explicit fallback
 * wins over humanising; a completely unknown key is spaced and sentence-cased instead.
 */
export function humanLabel(
  map: object,
  key: string | null | undefined,
  fallback?: string,
): string {
  if (!key) return fallback ?? "";
  const label = (map as Record<string, string | undefined>)[key];
  if (label) return label;
  if (fallback) return fallback;
  return humanizeKey(key);
}
