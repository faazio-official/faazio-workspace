"use client";

import { remote } from "@/lib/api/http";

/* ---------------------------- Platform tax settings --------------------------- */

export interface PlatformTaxSettings {
  platformGstPct: number;
  tcsPct: number;
  tdsPct: number;
  deliveryFeePaisa: number;
  pharmaRxPaymentMode: string;
  minOrderValuePaisa: number;
}

export async function getPlatformTaxSettings(): Promise<PlatformTaxSettings> {
  return remote.get<PlatformTaxSettings>("/admin/tax/settings");
}

export async function savePlatformTaxSettings(input: PlatformTaxSettings): Promise<PlatformTaxSettings> {
  return remote.put<PlatformTaxSettings>("/admin/tax/settings", input);
}

/* ------------------------------ Tax rule ledger ------------------------------ */

export interface TaxRuleVersion {
  id: string;
  version: number;
  status: string;
  effectiveFrom: string;
  effectiveTo?: string;
  vertical: string;
  chargeType: string;
  taxRegime: string;
  rateBps: number;
  noPanRateBps: number;
  hsnOrSac: string;
  displayMode: string;
  legalRef: string;
  caConfirmed: boolean;
  reason: string;
  createdBy?: string;
  publishedBy?: string;
  publishedAt?: string;
  createdAt?: string;
}

export type TaxRuleVersionInput = Omit<
  TaxRuleVersion,
  "id" | "status" | "createdBy" | "publishedBy" | "publishedAt" | "createdAt"
>;

export async function listTaxRuleVersions(): Promise<TaxRuleVersion[]> {
  return (await remote.get<TaxRuleVersion[]>("/admin/tax/rule-versions")) ?? [];
}

export async function createTaxRuleVersion(input: TaxRuleVersionInput): Promise<TaxRuleVersion> {
  return remote.post<TaxRuleVersion>("/admin/tax/rule-versions", input);
}

export async function updateTaxRuleVersion(
  id: string,
  input: Partial<TaxRuleVersionInput>,
): Promise<TaxRuleVersion> {
  return remote.put<TaxRuleVersion>(`/admin/tax/rule-versions/${encodeURIComponent(id)}`, input);
}

export async function publishTaxRuleVersion(id: string, reason: string): Promise<TaxRuleVersion> {
  return remote.post<TaxRuleVersion>(`/admin/tax/rule-versions/${encodeURIComponent(id)}/publish`, {
    reason,
  });
}

/* ------------------------------- Simulation ---------------------------------- */

export interface SimulationInput {
  vertical?: string;
  sellerId?: string;
  fulfilmentMode?: string;
  itemGrossPaisa?: number;
  deliveryFeePaisa?: number;
  platformFeePaisa?: number;
  distanceKm?: number;
  noPan?: boolean;
  offers?: OfferInput[];
  maxCombinedDiscountPct?: number;
  weather?: Partial<WeatherInput>;
  festival?: Partial<FestivalInput>;
  contract?: Partial<ContractInput>;
  taxRules?: TaxRuleInput[];
  legacyMenuMarkupPct?: number;
  legacyChargePct?: number;
  legacyFestivalDiscountPct?: number;
  legacyRainSurgePaisa?: number;
  legacyBaseDistanceKm?: number;
  legacyBaseFeePaisa?: number;
  legacyPerExtraKmPaisa?: number;
  [key: string]: unknown;
}

export interface OfferInput {
  couponId?: string;
  title?: string;
  valuePercent?: number;
  maxDiscountPaisa?: number;
  minOrderPaisa?: number;
  sellerShareBps?: number;
  platformShareBps?: number;
  stackingPolicy?: string;
  budgetCapPaisa?: number;
  spentPaisa?: number;
  active?: boolean;
  approvalStatus?: string;
  mrpBaselinePaisa?: number;
  sellingPricePaisa?: number;
  festivalId?: string;
}

export interface WeatherInput {
  id: string;
  mode: string;
  rainFeePaisa: number;
  riderShareBps: number;
  etaPadMinutes: number;
  expiresAt?: string;
  reason?: string;
  source?: string;
}

export interface FestivalInput {
  id: string;
  name: string;
  active: boolean;
  surgePaisa: number;
  platformFeeOverridePaisa?: number;
  autoRevertAt?: string;
}

export interface ContractInput {
  assignmentId?: string;
  tierId?: string;
  commissionBps: number;
  zeroCommBelowPaisa: number;
  closingFeeFixedPaisa: number;
  pgFeeBps: number;
  exclusivityDiscountBps: number;
  expiresAt?: string;
}

export interface TaxRuleInput {
  id?: string;
  status?: string;
  vertical: string;
  chargeType: string;
  taxRegime: string;
  rateBps: number;
  noPanRateBps: number;
  displayMode: string;
  legalRef?: string;
  caConfirmed?: boolean;
  effectiveFrom?: string;
  effectiveTo?: string;
}

export interface BuyerBill {
  itemGrossPaisa: number;
  discountPaisa: number;
  discountSellerPaisa: number;
  discountPlatformPaisa: number;
  deliveryFeePaisa: number;
  platformFeePaisa: number;
  weatherSurgePaisa: number;
  festivalSurgePaisa: number;
  taxPaisa: number;
  tcsPaisa: number;
  totalPaisa: number;
  displayMode: string;
}

export interface StatutoryTaxes {
  gstGoodsPaisa: number;
  gstDeliveryPaisa: number;
  gstPlatformFeePaisa: number;
  tcsPaisa: number;
  tdsPaisa: number;
  totalPaisa: number;
}

export interface CommercialDeductions {
  commissionPaisa: number;
  closingFeePaisa: number;
  pgFeePaisa: number;
  sellerDiscountPaisa: number;
  platformDiscountPaisa: number;
  totalPaisa: number;
}

export interface NetSettlement {
  sellerPayoutPaisa: number;
  platformNetPaisa: number;
  riderWeatherBonusPaisa: number;
  netPaisa: number;
}

export interface EvalResult {
  buyerBill: BuyerBill;
  statutoryTaxes: StatutoryTaxes;
  commercialDeductions: CommercialDeductions;
  netSettlement: NetSettlement;
  appliedRuleRefs: string[];
  warnings: string[];
  blocked?: boolean;
  blockReason?: string;
}

export interface SimulateDiff {
  baseline: EvalResult;
  candidate: EvalResult;
  delta: Record<string, number>;
}

export interface SimulateRequest {
  input?: SimulationInput;
  baseline?: SimulationInput;
  candidate?: SimulationInput;
}

export async function simulatePricing(req: SimulateRequest): Promise<SimulateDiff> {
  return remote.post<SimulateDiff>("/admin/tax/simulate", req);
}

/* --------------------------------- Weather ----------------------------------- */

export interface WeatherUsageRow {
  date: string;
  calls: number;
}

export interface WeatherUsage {
  fy: string;
  limit: number;
  used: number;
  remaining: number;
  warning: boolean;
  daily: WeatherUsageRow[];
  lastFetchedAt?: string;
  stalenessSeconds: number;
  stationCoverage: string;
  ordersImpacted24h: number;
}

export interface WeatherOverride {
  id: string;
  districtCode: string;
  h3Cell?: string;
  vertical?: string;
  mode: string;
  rainFeePaisa: number;
  riderShareBps: number;
  etaPadMinutes: number;
  minRainIntensityMmPerMin?: number;
  expiresAt?: string;
  reason: string;
  actorId?: string;
  createdAt?: string;
  revertedAt?: string;
  active: boolean;
}

export type WeatherOverrideInput = Omit<
  WeatherOverride,
  "id" | "actorId" | "createdAt" | "revertedAt" | "active"
>;

export async function getWeatherUsage(): Promise<WeatherUsage> {
  return remote.get<WeatherUsage>("/admin/weather/usage");
}

export async function listWeatherOverrides(activeOnly = false): Promise<WeatherOverride[]> {
  const q = activeOnly ? "?active=true" : "";
  return (await remote.get<WeatherOverride[]>(`/admin/weather/overrides${q}`)) ?? [];
}

export async function createWeatherOverride(input: WeatherOverrideInput): Promise<WeatherOverride> {
  return remote.post<WeatherOverride>("/admin/weather/overrides", input);
}

export async function revertWeatherOverride(id: string): Promise<void> {
  await remote.post(`/admin/weather/overrides/${encodeURIComponent(id)}/revert`, {});
}

/** Legacy cell-level override kept for backward compatibility. */
export async function setLegacyWeatherOverride(input: {
  cellId?: string;
  districtCode?: string;
  raining?: boolean;
  mode?: string;
  vertical?: string;
  ttlMinutes?: number;
  expiresAt?: string;
  rainFeePaisa?: number;
  riderShareBps?: number;
  reason?: string;
}): Promise<unknown> {
  return remote.put("/admin/weather/override", input);
}

/* ------------------------------ Festival calendar ---------------------------- */

export interface FestivalEnvelope {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  surgePaisa: number;
  active: boolean;
  districtCode?: string;
  verticals?: string[];
  phase?: string;
  autoRevertAt?: string;
  sduiCampaignId?: string;
  platformFeeOverridePaisa?: number;
  nominationOpensAt?: string;
  nominationClosesAt?: string;
  status?: string;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type FestivalEnvelopeInput = Omit<
  FestivalEnvelope,
  "id" | "active" | "createdBy" | "createdAt" | "updatedAt" | "status"
>;

export type FestivalEnvelopeUpdate = Partial<FestivalEnvelopeInput> & { active?: boolean };

export async function listFestivalCalendar(): Promise<FestivalEnvelope[]> {
  return (await remote.get<FestivalEnvelope[]>("/admin/festival/calendar")) ?? [];
}

export async function createFestivalEnvelope(input: FestivalEnvelopeInput): Promise<FestivalEnvelope> {
  return remote.post<FestivalEnvelope>("/admin/festival/calendar", input);
}

export async function updateFestivalEnvelope(
  id: string,
  input: FestivalEnvelopeUpdate,
): Promise<FestivalEnvelope> {
  return remote.put<FestivalEnvelope>(`/admin/festival/calendar/${encodeURIComponent(id)}`, input);
}

export async function deleteFestivalEnvelope(id: string): Promise<void> {
  await remote.delete(`/admin/festival/calendar/${encodeURIComponent(id)}`);
}

/* --------------------------- Contract tiers & offers -------------------------- */

export interface ContractTier {
  tierCode: string;
  name: string;
  description: string;
  commissionPct: number;
  settlementDays: number;
  settlementTerms: string;
  rateCardVersion: string;
  vertical: string;
  commissionBps: number;
  zeroCommBelowPaisa: number;
  closingFeeFixedPaisa: number;
  pgFeeBps: number;
  exclusivityDiscountBps: number;
  payoutCycleDays: number;
  isActive: boolean;
  notes: string;
}

export interface ContractAssignment {
  id: string;
  sellerId: string;
  tierId: string;
  customCommissionBps?: number;
  customClosingFeePaisa?: number;
  customPayoutCycleDays?: number;
  effectiveFrom: string;
  expiresAt?: string;
  reason: string;
  actorId?: string;
  createdAt?: string;
  active: boolean;
  autoRevertsToBase: boolean;
}

export type ContractAssignmentInput = Omit<
  ContractAssignment,
  "id" | "actorId" | "createdAt" | "active" | "autoRevertsToBase" | "effectiveFrom"
> & { effectiveFrom?: string };

export async function listContractTiers(): Promise<ContractTier[]> {
  return (await remote.get<ContractTier[]>("/admin/sellers/contract-tiers")) ?? [];
}

export async function createContractTier(input: ContractTier): Promise<ContractTier> {
  return remote.post<ContractTier>("/admin/sellers/contract-tiers", input);
}

export async function updateContractTier(
  code: string,
  input: Partial<ContractTier>,
): Promise<ContractTier> {
  return remote.put<ContractTier>(`/admin/sellers/contract-tiers/${encodeURIComponent(code)}`, input);
}

export async function listContractAssignments(): Promise<ContractAssignment[]> {
  return (await remote.get<ContractAssignment[]>("/admin/sellers/contract-assignments")) ?? [];
}

export async function createContractAssignment(
  input: ContractAssignmentInput,
): Promise<ContractAssignment> {
  return remote.post<ContractAssignment>("/admin/sellers/contract-assignments", input);
}

export async function updateContractAssignment(
  id: string,
  input: Partial<ContractAssignmentInput>,
): Promise<ContractAssignment> {
  return remote.put<ContractAssignment>(
    `/admin/sellers/contract-assignments/${encodeURIComponent(id)}`,
    input,
  );
}

export interface OfferPolicy {
  maxDiscountPct: number;
  maxCombinedDiscountPct: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface OfferGovernanceItem {
  couponId: string;
  code?: string;
  title: string;
  storeId?: string;
  valuePercent: number;
  maxDiscountPaisa: number;
  minOrderPaisa: number;
  sellerShareBps: number;
  platformShareBps: number;
  stackingPolicy: string;
  budgetCapPaisa: number;
  spentPaisa: number;
  active: boolean;
  approvalStatus: string;
  festivalId?: string;
}

export async function getOfferGovernance(): Promise<{
  items: OfferGovernanceItem[];
  policy: OfferPolicy;
}> {
  return remote.get<{ items: OfferGovernanceItem[]; policy: OfferPolicy }>(
    "/admin/store-offers/governance",
  );
}

export async function setOfferApproval(
  id: string,
  input: { status: string; sellerShareBps?: number; reason?: string },
): Promise<OfferGovernanceItem> {
  return remote.put<OfferGovernanceItem>(
    `/admin/store-offers/${encodeURIComponent(id)}/approval`,
    input,
  );
}

export async function killStoreOffer(id: string, reason: string): Promise<OfferGovernanceItem> {
  return remote.post<OfferGovernanceItem>(
    `/admin/store-offers/${encodeURIComponent(id)}/kill`,
    { reason },
  );
}

export async function saveOfferPolicy(policy: OfferPolicy): Promise<OfferPolicy> {
  return remote.put<OfferPolicy>("/admin/promo/offer-policy", policy);
}

/* ---------------------------------- Helpers ---------------------------------- */

export const paisaToRupees = (paisa: number) => Math.round(paisa) / 100;

export function formatINR(paisa: number): string {
  return `₹${(Math.round(paisa) / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
