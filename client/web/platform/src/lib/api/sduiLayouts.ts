"use client";
// SDUI control-plane endpoints (gateway internal/sdui/control_handler.go). SUPER_ADMIN only.
import { ApiError, remote } from "@/lib/api/http";
import { config } from "@/lib/config";
import { normalizeMediaUrls } from "@/lib/media/mediaUrl";
import {
  SDUI_SCHEMA_VERSION,
  SDUI_TTL_SECONDS,
  type SduiLayoutPayload,
  type SduiScreen,
  type SduiVertical,
} from "@/lib/sdui/layoutSchema";
import type { SduiSection } from "@/data/types";

/** A publish payload is one document: header theme + widgets + the screen's sections. */
type PublishPayload = SduiLayoutPayload & { sections?: SduiSection[] };

export interface SduiLayoutVersion {
  id: string;
  vertical: string;
  screen: string;
  districtId: string;
  versionNum: number;
  schemaVersion: string;
  note?: string;
  publishedBy?: string;
  publishedAt: string;
  isLive: boolean;
  /** True when this answer replayed a click that already published: the row is that write's. */
  duplicate?: boolean;
  /** The stored document: header theme, widgets and the screen's sections. */
  payload?: SduiLayoutPayload & { sections?: SduiSection[] };
}

export interface SduiPointer {
  vertical: string;
  screen: string;
  districtId: string;
  versionId: string;
  versionNum: number;
  schemaVersion: string;
  epoch: number;
  publishedBy?: string;
  updatedAt: string;
}

export interface SduiDistrict {
  code: string;
  name: string;
  state: string;
}

interface Scope {
  vertical: SduiVertical;
  screen: SduiScreen;
  districtId?: string;
}

export async function listSduiVersions(scope: Scope): Promise<SduiLayoutVersion[]> {
  const res = await remote.get<{ versions: SduiLayoutVersion[] | null }>("/admin/sdui/versions", {
    query: {
      vertical: scope.vertical,
      screen: scope.screen,
      district_id: canonicalDistrict(scope.districtId),
    },
    cache: "no-store",
  });
  return (res.versions ?? []).map((version) => ({
    ...version,
    ...(version.payload
      ? { payload: normalizeMediaUrls(version.payload, config.mediaCdnBase) as SduiLayoutPayload }
      : {}),
  }));
}

export async function listSduiPointers(scope: Scope): Promise<SduiPointer[]> {
  const res = await remote.get<{ pointers: SduiPointer[] | null }>("/admin/sdui/layouts", {
    query: {
      vertical: scope.vertical,
      screen: scope.screen,
      district_id: canonicalDistrict(scope.districtId),
    },
    cache: "no-store",
  });
  return res.pointers ?? [];
}

export async function listSduiDistricts(): Promise<SduiDistrict[]> {
  const res = await remote.get<{ districts: SduiDistrict[] | null }>("/admin/sdui/districts", {
    cache: "no-store",
  });
  return res.districts ?? [];
}

export async function publishSduiLayout(input: {
  vertical: SduiVertical;
  screen: SduiScreen;
  districtId: string;
  payload: PublishPayload;
  note: string;
  /** Same value the section save carries: one click must not append two versions. */
  idempotencyKey?: string | undefined;
  /**
   * The version this edit was loaded from. The gateway refuses the publish (409) when the live
   * version moved, so one admin's save can never overwrite another's. 0 is a real base — "nothing
   * was published when I loaded this scope" — so a first publish that loses a race is refused too;
   * omit it only where no precondition is wanted.
   */
  baseVersionNum?: number | undefined;
}): Promise<SduiLayoutVersion> {
  // Sections live in the same row as the theme and the widgets: a hero or theme publish that sent a
  // payload without them would blank the screen's rails. Carry the stored sections unless the caller
  // is publishing a new set.
  const sections =
    input.payload.sections ??
    (await fetchSduiHomeSections(input.vertical, input.screen, input.districtId)).sections;
  return remote.post<SduiLayoutVersion>(
    "/admin/sdui/layouts/publish",
    {
      vertical: input.vertical,
      screen: input.screen,
      district_id: canonicalDistrict(input.districtId),
      note: input.note,
      payload: { ...input.payload, sections },
      ...(input.baseVersionNum !== undefined ? { base_version_num: input.baseVersionNum } : {}),
    },
    { idempotencyKey: input.idempotencyKey },
  );
}

export async function rollbackSduiLayout(input: {
  vertical: SduiVertical;
  screen: SduiScreen;
  districtId: string;
  versionId: string;
}): Promise<SduiPointer> {
  return remote.post<SduiPointer>("/admin/sdui/layouts/rollback", {
    vertical: input.vertical,
    screen: input.screen,
    district_id: input.districtId,
    version_id: input.versionId,
  });
}

/**
 * Uploads a poster through the same-origin gateway proxy, which writes it to R2 server-side and
 * returns the immutable public URL. The bytes never go browser→R2 directly, so no bucket CORS rule is
 * required for the portal origin.
 */
const POSTER_CONTENT_TYPES = new Set(["image/webp", "image/jpeg", "image/png"]);

export async function uploadSduiPoster(
  file: File,
  folder?: "categories",
): Promise<string> {
  // The gateway keys the object by Content-Type, so an empty or guessed type would be rejected
  // upstream with a message that never reaches the operator. Refuse here, with the reason.
  const contentType = (file.type || "").trim().toLowerCase();
  if (!POSTER_CONTENT_TYPES.has(contentType)) {
    const message = `Poster must be a WebP, JPEG or PNG image — this file is ${file.type || "of unknown type"}.`;
    console.error("[sdui] poster upload rejected before send", { name: file.name, type: file.type, size: file.size });
    throw new Error(message);
  }
  // folder=categories writes category rail art under categories/image/ instead of the hero-poster
  // prefix, so an R2 lifecycle rule or purge can target one surface without touching the other.
  const query = folder ? `?folder=${encodeURIComponent(folder)}` : "";
  const res = await fetch(`/api/gateway/admin/sdui/media${query}`, {
    method: "POST",
    headers: { "Content-Type": contentType, Accept: "application/json" },
    body: file,
    credentials: "include",
  });
  // Read the body as text first: a host-level 413 or a proxy 502 is HTML, not JSON, and swallowing
  // that parse failure is what hid the real reason behind a bare status code.
  const text = await res.text();
  let data: { url?: string; error?: string } | null = null;
  try {
    data = text ? (JSON.parse(text) as { url?: string; error?: string }) : null;
  } catch {
    data = null;
  }
  if (!res.ok || !data?.url) {
    const detail = data?.error ?? text.trim().slice(0, 300);
    const message = detail
      ? `Poster upload failed (${res.status}): ${detail}`
      : `Poster upload failed (${res.status} ${res.statusText || "error"})`;
    console.error("[sdui] poster upload failed", { status: res.status, body: text.slice(0, 1000) });
    throw new Error(message);
  }
  return normalizeMediaUrls(data.url, config.mediaCdnBase);
}

export interface SduiLiveLayout {
  schemaVersion: string;
  serverTimestampUtc: string;
  ttlSeconds: number;
  districtId: string;
  versionNum: number;
  sduiVersionEpoch: number;
  /** Null only when the scope has never been published and the caller allowed a missing document. */
  headerTheme: SduiLayoutPayload["header_theme"] | null;
  widgets: SduiLayoutPayload["widgets"];
  /** False when nothing is published: the app is serving the shipped layout for this scope. */
  published: boolean;
}

/** The gateway's `sdui.LayoutResponse` (snake_case, `contracts/sdui_scope.go`). */
interface WireLiveLayout {
  schema_version: string;
  server_timestamp_utc: string;
  ttl_seconds: number;
  district_id: string;
  version_num: number;
  sdui_version_epoch: number;
  header_theme: SduiLayoutPayload["header_theme"];
  widgets: SduiLayoutPayload["widgets"];
}

/**
 * The exact compiled payload the apps receive right now (server clock included).
 *
 * A scope that was never published answers `404 sdui_layout_missing` — the gateway has no widget
 * document to compile, because the apps fall back to their shipped header. The Studio's publish path
 * reads this plane before it writes (to carry the live hero), so `allowMissing` turns that 404 into an
 * explicit "nothing published" answer: otherwise the first publish of a surface that ships no sections
 * (Mart) aborted before the publish POST was ever sent.
 */
export async function fetchSduiLiveLayout(
  scope: Scope,
  options: { fresh?: boolean; allowMissing?: boolean } = {},
): Promise<SduiLiveLayout> {
  let res: WireLiveLayout;
  try {
    res = await remote.get<WireLiveLayout>("/sdui/layout", {
      query: { vertical: scope.vertical, screen: scope.screen, district_id: scope.districtId ?? "" },
      cache: "no-store",
    });
  } catch (cause) {
    // Only the documented "no layout for this screen" answer is optional; every other failure
    // (a timeout, a 503, a malformed stored document) still reaches the caller.
    if (
      options.allowMissing &&
      cause instanceof ApiError &&
      cause.status === 404 &&
      cause.code === "sdui_layout_missing"
    ) {
      return {
        schemaVersion: SDUI_SCHEMA_VERSION,
        serverTimestampUtc: new Date().toISOString(),
        ttlSeconds: SDUI_TTL_SECONDS,
        districtId: canonicalDistrict(scope.districtId),
        versionNum: 0,
        sduiVersionEpoch: 0,
        headerTheme: null,
        widgets: [],
        published: false,
      };
    }
    throw cause;
  }
  return {
    schemaVersion: res.schema_version,
    serverTimestampUtc: res.server_timestamp_utc,
    ttlSeconds: res.ttl_seconds,
    districtId: res.district_id,
    versionNum: res.version_num,
    sduiVersionEpoch: res.sdui_version_epoch,
    headerTheme: res.header_theme,
    widgets: res.widgets,
    published: true,
  };
}

/* ------------------------------------------ feed plane ------------------------------------------ */

/**
 * ADMIN read/write of the section (feed) plane: the sections of (vertical, screen, district) in the
 * same Postgres document as the header theme and the widgets — `admins.sdui_layout_versions`.
 */
export interface SduiHomeSections {
  layoutId: string;
  locale: string;
  districtId?: string;
  version: number;
  sections: SduiFeedSection[];
}

/** One section of the feed plane (`contracts.SduiSection`). Ids only — never embedded products. */
export interface SduiFeedSection {
  id: string;
  title: string;
  subtitle?: string | undefined;
  accent: string;
  kind?: string | undefined;
  fillMode?: string | undefined;
  limit?: number | undefined;
  preset?: Record<string, unknown> | undefined;
  /** A picked root category matches its whole subtree server-side, so both are canonical. */
  taxonomyCategoryIds?: string[] | undefined;
  hideWhenEmpty?: boolean | undefined;
  seeAllLabel?: string | undefined;
  seeAllRoute?: string | undefined;
  sort?: string | undefined;
  activeFrom?: string | undefined;
  activeTo?: string | undefined;
  activeWindows?: { start: string; end: string }[] | undefined;
  maxDistanceKm?: number | undefined;
  /** Inline sponsored-ads toggle (0208). Absent = ON; the engine owns the count and placement. */
  inlineAds?: boolean | undefined;
  districtIds?: string[] | undefined;
  /** Persisted visibility: a hidden section stays in the document, out of every compiled feed. */
  hidden?: boolean | undefined;
  vertical?: string | undefined;
  screen?: string | undefined;
  productIds: string[];
  storeIds?: string[] | undefined;
  chips?: {
    id: string;
    label: string;
    accent: string;
    productIds: string[];
  }[] | undefined;
  campaigns?: {
    id: string;
    storeId: string;
    productIds: string[];
    carousel: number;
  }[] | undefined;
}

function canonicalDistrict(district?: string | undefined): string {
  const value = (district ?? "").trim().toUpperCase();
  return ["", "GLOBAL", "ALL", "PAN_INDIA", "PANINDIA", "INDIA"].includes(value) ? "" : value;
}

function homeQuery(district?: string | undefined): { district?: string | undefined } {
  const value = canonicalDistrict(district);
  return value ? { district: value } : {};
}

/** One screen document's stored sections: exactly what is published for (vertical, screen, district). */
interface StoredScreenLayout {
  schema_version: string;
  version_num: number;
  district_id: string;
  sections?: SduiFeedSection[] | undefined;
  sections_published?: boolean | undefined;
  /** True when a district read answered the nationwide document (this district has none). */
  sections_inherited?: boolean | undefined;
}

function screenQuery(vertical: string, screen: string, district?: string | undefined) {
  return { vertical, screen, district_id: canonicalDistrict(district) };
}

/**
 * Sections of one screen document. There is one store: the sections live in the same
 * `admins.sdui_layout_versions` row as the header theme and the widgets, so this read is the same
 * version the app gets. `sectionsPublished: false` means the scope has no document yet and the
 * gateway is serving the shipped layout; `sectionsInherited` means a district read answered the
 * nationwide (PAN_INDIA) document because that district has none of its own.
 *
 * It is `GET /admin/sdui/layout`, not the public read: the section plane names hidden rails,
 * district targeting and dayparting windows, so the gateway serves it to a SUPER_ADMIN session only.
 */
/**
 * A stored legacy hero section still present in an old document. The hero banner is a widget on the
 * widget plane now; carrying this section into a publish would be refused by the gateway.
 */
const LEGACY_HERO_IDS = new Set(["adBanner", "martHero", "foodHero", "pharmaHero"]);
function isRetiredHeroSection(section: SduiFeedSection): boolean {
  return section.kind === "heroCarousel" || LEGACY_HERO_IDS.has(section.id);
}

export async function fetchSduiHomeSections(
  vertical: string,
  screen: string,
  district?: string | undefined,
): Promise<SduiHomeSections & { sectionsPublished: boolean; sectionsInherited: boolean }> {
  const res = await remote.get<StoredScreenLayout>("/admin/sdui/layout", {
    query: screenQuery(vertical, screen, district),
    cache: "no-store",
  });
  return {
    layoutId: `${vertical}:${screen}:${canonicalDistrict(district) || "PAN_INDIA"}`,
    locale: "en",
    districtId: res.district_id,
    version: res.version_num,
    sections: (res.sections ?? []).filter((section) => !isRetiredHeroSection(section)),
    sectionsPublished: res.sections_published === true,
    sectionsInherited: res.sections_inherited === true,
  };
}

/** Restores the shipped layout (header, widgets and sections) for one scope. */
export async function resetSduiHomeSections(
  vertical: string,
  screen: string,
  district?: string | undefined,
): Promise<SduiHomeSections & { sectionsPublished: boolean; sectionsInherited: boolean }> {
  await remote.post<SduiLayoutVersion>("/admin/sdui/layouts/reset", {
    vertical,
    screen,
    district_id: canonicalDistrict(district),
  });
  return fetchSduiHomeSections(vertical, screen, district);
}

/**
 * One compiled product row of a preview (`contracts.Product`). Every field is read from the live
 * catalog by the gateway — the Studio never authors or invents a row.
 */
export interface SduiPreviewProduct {
  id: string;
  name: string;
  image?: string | null;
  emoji?: string | null;
  price: number;
  originalPrice?: number | null;
  unit?: string | undefined;
  packType?: string | undefined;
  netQty?: number | undefined;
  netUnit?: string | undefined;
  rating?: number | undefined;
  storeId?: string | undefined;
  isAvailableNow?: boolean | undefined;
}

/** One compiled store row (dining rails). Joined live from the directory context. */
export interface SduiPreviewStore {
  id: string;
  name: string;
  coverImage?: string | null;
  emoji?: string | null;
  rating?: number | undefined;
  deliveryTime?: string | undefined;
  distance?: string | undefined;
  distanceKm?: number | undefined;
  offerTag?: string | undefined;
}

/**
 * One compiled dish row of a `dishRail` (`contracts.DishCard`). It is a `directory.menus` row, not
 * a catalogue product: money is in rupees, and the taxonomy placement travels so the canvas can show
 * which section/sub-category the rail resolved.
 */
export interface SduiPreviewDish {
  id: string;
  name: string;
  nameTa?: string | undefined;
  venueId: string;
  venue?: string | undefined;
  image?: string | null;
  price: number;
  originalPrice?: number | null;
  isVeg?: boolean | null;
  rating?: number | undefined;
  inStock?: boolean | undefined;
  sectionId?: string | undefined;
  sectionName?: string | undefined;
  subCategoryId?: string | undefined;
  subCategoryName?: string | undefined;
}

/** A draft section compiled against live data: the authored section plus the rows it resolves to. */
export interface SduiPreviewSection extends SduiFeedSection {
  products: SduiPreviewProduct[];
  stores?: SduiPreviewStore[] | undefined;
  /** Rows of a `dishRail`: the district's ACTIVE dishes, scoped to the rail's taxonomy leaves. */
  dishes?: SduiPreviewDish[] | undefined;
}

/** The `POST /admin/sdui/preview` envelope (`sdui.previewResponse`). */
export interface SduiPreview {
  locale: string;
  districtId: string;
  compiledAt: string;
  sections: SduiPreviewSection[];
}

/**
 * Compiles an unsaved draft through the same pass the app's feed uses, so `fillMode: "auto"` rails
 * return their real resolved products/stores. Read-only on the server: no layout write, no cache.
 */
export async function previewSduiSections(
  sections: SduiFeedSection[],
  opts: { district?: string | undefined; locale?: string | undefined } = {},
): Promise<SduiPreview> {
  const res = await remote.post<SduiPreview>(
    "/admin/sdui/preview",
    { locale: opts.locale ?? "en", districtId: canonicalDistrict(opts.district), sections },
    { query: homeQuery(opts.district), cache: "no-store" },
  );
  return { ...res, sections: res.sections ?? [] };
}
