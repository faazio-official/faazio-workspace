"use client";
// Typed client for the 0179 hierarchy + approvals API. Server shapes live in
// server/gateway/internal/hierarchy/repo.go and internal/approvals/approvals.go.
import { remote } from "./http";

export type DelegableRole =
  | "SUPER_SUB_ADMIN"
  | "SUPER_ZONAL_ADMIN"
  | "JILLA_ADMIN"
  | "JILLA_SUB_ADMIN"
  | "DISTRICT_ADMIN"
  | "DISTRICT_SUB_ADMIN"
  | "ZONAL_ADMIN"
  | "ZONAL_SUB_ADMIN";

export interface DelegatedAdmin {
  userId: string;
  email: string;
  displayName: string;
  role: string;
  districtCode?: string;
  stateCode?: string;
  phone?: string;
  active: boolean;
  mustChange: boolean;
  capabilities: string[];
  effectiveCapabilities: string[];
  scopeDistricts?: string[];
  scopeJillas?: string[];
  scopeZones?: string[];
  martAccess?: boolean;
  foodAccess?: boolean;
  pharmaAccess?: boolean;
  parentUserId?: string;
  delegationFlags?: Record<string, boolean>;
  grantVersion: number;
  grantExpiresAt?: string;
  grantExpired: boolean;
  grantLimits?: Record<string, unknown>;
  grantedBy?: string;
  createdAt?: string;
}

/** The geographic hierarchy the picker renders (GET /admin/hierarchy/geo). */
export interface GeoDistrict {
  districtCode: string;
  districtName: string;
  stateCode: string;
  jillaCode?: string;
  zoneCode?: string;
  martEnabled: boolean;
  foodEnabled: boolean;
  pharmaEnabled: boolean;
}

export interface HierarchyGeo {
  states: string[];
  jillas: string[];
  districts: GeoDistrict[];
  zones: string[];
}

export interface CapabilityMeta {
  key: string;
  label: string;
  description: string;
  /** One concrete sentence showing what the permission lets an admin do. */
  example?: string;
  /** The console section the permission belongs to (title case, from the registry). */
  category?: string;
  scope: string;
  risk: "normal" | "destructive" | "owner-only";
  /** The plain-English badge the editor renders. */
  riskBadge?: "standard" | "approval_required" | "owner_only";
  dualControl?: boolean;
  /** The admin pages this permission unlocks. */
  pages?: string[];
  dependsOn?: string[];
}

export interface HierarchyCatalog {
  capabilities: CapabilityMeta[];
  baselines: Record<string, string[]>;
}

export interface GrantHistoryEntry {
  changeKind: string;
  actorUserId: string;
  actorRole: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface CreateAdminInput {
  email: string;
  displayName: string;
  role: DelegableRole;
  districtCode?: string | undefined;
  districts?: string[] | undefined;
  jillas?: string[] | undefined;
  zones?: string[] | undefined;
  phone?: string | undefined;
  capabilities: string[];
  limits?: Record<string, unknown> | undefined;
  expiresAt?: string | undefined;
  password?: string | undefined;
  inviteMode?: "invite" | "password" | undefined;
  martAccess?: boolean | undefined;
  foodAccess?: boolean | undefined;
  pharmaAccess?: boolean | undefined;
  delegation?: Record<string, boolean> | undefined;
}

export interface UpdateAdminPatch {
  capabilities?: string[] | undefined;
  districts?: string[] | undefined;
  jillas?: string[] | undefined;
  zones?: string[] | undefined;
  limits?: Record<string, unknown> | undefined;
  expiresAt?: string | null | undefined;
  active?: boolean | undefined;
  delegation?: Record<string, boolean> | undefined;
  phone?: string | undefined;
  martAccess?: boolean | undefined;
  foodAccess?: boolean | undefined;
  pharmaAccess?: boolean | undefined;
}

export async function listAdmins(): Promise<DelegatedAdmin[]> {
  const res = await remote.get<{ admins: DelegatedAdmin[] }>("/admin/hierarchy/admins");
  return res.admins ?? [];
}

export async function getAdmin(id: string): Promise<DelegatedAdmin> {
  return remote.get<DelegatedAdmin>(`/admin/hierarchy/admins/${encodeURIComponent(id)}`);
}

export async function createAdmin(input: CreateAdminInput): Promise<DelegatedAdmin> {
  return remote.post<DelegatedAdmin>("/admin/hierarchy/admins", input);
}

export async function updateAdmin(id: string, patch: UpdateAdminPatch): Promise<DelegatedAdmin> {
  return remote.patch<DelegatedAdmin>(`/admin/hierarchy/admins/${encodeURIComponent(id)}`, patch);
}

export async function deleteAdmin(id: string): Promise<void> {
  await remote.delete(`/admin/hierarchy/admins/${encodeURIComponent(id)}`);
}

export async function adminHistory(id: string): Promise<GrantHistoryEntry[]> {
  const res = await remote.get<{ history: GrantHistoryEntry[] }>(
    `/admin/hierarchy/admins/${encodeURIComponent(id)}/history`,
  );
  return res.history ?? [];
}

export async function hierarchyCatalog(): Promise<HierarchyCatalog> {
  return remote.get<HierarchyCatalog>("/admin/hierarchy/capabilities");
}

export async function hierarchyGeo(): Promise<HierarchyGeo> {
  return remote.get<HierarchyGeo>("/admin/hierarchy/geo");
}

/* --------------------------------- approvals ------------------------------ */

export interface ApprovalRequest {
  approvalId: string;
  capability: string;
  action: string;
  payload: unknown;
  requesterId: string;
  requesterRole: string;
  districtCode?: string;
  status: "pending" | "approved" | "rejected" | string;
  deciderId?: string;
  decidedAt?: string;
  decisionNote?: string;
  executedAt?: string;
  errorMessage?: string;
  createdAt: string;
}

export interface ApprovalAction {
  action: string;
  capability: string;
  summary: string;
  method: string;
  path: string;
}

export async function listApprovals(status?: string): Promise<ApprovalRequest[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await remote.get<{ approvals: ApprovalRequest[] }>(`/admin/approvals/${query}`);
  return res.approvals ?? [];
}

export async function listApprovalActions(): Promise<ApprovalAction[]> {
  const res = await remote.get<{ actions: ApprovalAction[] }>("/admin/approvals/actions");
  return res.actions ?? [];
}

export async function decideApproval(
  id: string,
  decision: "approve" | "reject",
  note: string,
): Promise<ApprovalRequest> {
  return remote.post<ApprovalRequest>(
    `/admin/approvals/${encodeURIComponent(id)}/decide`,
    { decision, note },
  );
}

export async function raiseApproval(
  action: string,
  capability: string,
  payload: unknown,
): Promise<ApprovalRequest> {
  return remote.post<ApprovalRequest>("/admin/approvals", { action, capability, payload });
}
