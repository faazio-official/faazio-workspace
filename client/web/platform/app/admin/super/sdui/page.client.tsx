"use client";

// Super Admin · App layout — the 3-pane SDUI Studio.
//
// Left: the locked native widget palette. Centre: the 375px phone canvas with the header the app
// pins and the ordered section stack. Right: the locked-preset inspector for the selected section.
// Publishing is one atomic write — POST /admin/sdui/layouts/publish carries the section plane plus
// this screen's hero widget and header theme into the one Postgres document the app's Home feed is
// compiled from, and the read-back is GET /admin/sdui/layout (super-admin, no edge, no compile cache).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ImagePlus,
  Loader2,
  Palette,
  RefreshCw,
  Save,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SuperHubTabs } from "@/components/admin/SuperHubTabs";
import { SectionCard } from "@/components/patterns/SectionCard";
import {
  PhoneCanvas,
  type HeaderPreview,
} from "@/components/sdui/studio/PhoneCanvas";
import {
  EMPTY_SECTION,
  type CanvasSectionData,
} from "@/components/sdui/studio/CanvasSections";
import { HeaderThemeEditor } from "@/components/sdui/studio/HeaderThemeEditor";
import { HeroBannerEditor } from "@/components/sdui/studio/HeroBannerEditor";
import { SectionInspector } from "@/components/sdui/studio/SectionInspector";
import { WidgetPalette } from "@/components/sdui/studio/WidgetPalette";
import { VersionDrawer } from "@/components/sdui/studio/VersionDrawer";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useDistricts, useLiveProducts, useSduiLayouts, useStores, useStudioCategoryTree } from "@/lib/api/hooks";
import { recordSduiLayoutHome } from "@/lib/api";
import {
  fetchSduiHomeSections,
  fetchSduiLiveLayout,
  previewSduiSections,
  publishSduiLayout,
  resetSduiHomeSections,
  type SduiPreviewSection,
} from "@/lib/api/sduiLayouts";
import {
  SDUI_SCHEMA_VERSION,
  defaultHeaderThemeFor,
  type SduiHeaderTheme,
  type SduiLayoutPayload,
  type SduiWidget,
  validateLayout,
} from "@/lib/sdui/layoutSchema";
import {
  EMPTY_HERO_DRAFT,
  heroDraftFromWidget,
  heroSurfaceFor,
  liveHeroWidget,
  withHero,
  withoutHero,
  type HeroDraft,
} from "@/lib/sdui/hero";
import { resolveImage } from "@/lib/media/productImages";
import { ApiError } from "@/lib/api/http";
import {
  STUDIO_SCREENS,
  type SectionKind,
  type StudioScreen,
  appendForScreen,
  cloneSection,
  makeSection,
  moveWithinScreen,
  screenOf,
} from "@/lib/sdui/studio";
import { cn } from "@/lib/utils";
import type { SduiSection } from "@/data/types";

/** A toast line that keeps the gateway's HTTP status and error body instead of a bare "failed". */
function publishError(prefix: string, cause: unknown): string {
  if (cause instanceof ApiError) return `${prefix} (HTTP ${cause.status}) — ${cause.message}`;
  return `${prefix} — ${cause instanceof Error ? cause.message : "unknown error"}`;
}

/** A stored legacy hero section still loaded from an old document: never shown or republished. */
const LEGACY_HERO_IDS = new Set(["adBanner", "martHero", "foodHero", "pharmaHero"]);
function isLegacyHeroSection(section: SduiSection): boolean {
  return section.kind === "heroCarousel" || LEGACY_HERO_IDS.has(section.id);
}

export default function SuperSduiStudio() {
  const districts = useDistricts();
  const liveProducts = useLiveProducts({});
  const productOptions = useMemo(
    () =>
      liveProducts.data.map((row) => ({
        id: row.productId,
        name: row.name,
        sector: row.sector,
      })),
    [liveProducts.data],
  );
  // Store pinning reads the portal's own store registry — the same records the seller console lists.
  const portalStores = useStores();
  const storeOptions = useMemo(
    () => portalStores.map((store) => ({ id: store.storeId, name: store.name })),
    [portalStores],
  );

  const [screen, setScreen] = useState<StudioScreen>("home");
  // The picker offers the tree of the surface being edited (all three apps on Main Home), so a rail
  // can never be published with a leaf of another app and compile to 0 rows.
  const leaves = useStudioCategoryTree(screen);
  const [district, setDistrict] = useState("");
  const storedLayouts = useSduiLayouts({ layoutId: "home", districtId: district });
  const storedSections = useMemo(() => storedLayouts[0]?.sections ?? [], [storedLayouts]);
  const [sections, setSections] = useState<SduiSection[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishErrorMsg, setPublishErrorMsg] = useState<string | null>(null);
  /** False while the loaded scope has no published document (the gateway is serving the shipped one). */
  const [sectionsPublished, setSectionsPublished] = useState(true);
  /** True while a district read is answering the nationwide document (this district has none). */
  const [sectionsInherited, setSectionsInherited] = useState(false);
  /**
   * The version this canvas was loaded from. Every publish sends it as its base, so a save written
   * against a document another admin has since replaced is refused (409) instead of erasing it.
   */
  const [loadedVersion, setLoadedVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [theme, setTheme] = useState<SduiHeaderTheme | null>(null);
  const [themeError, setThemeError] = useState<string | null>(null);
  /** A scope with no published document: said plainly, next to the theme it leaves unset. */
  const [themeNotice, setThemeNotice] = useState<string | null>(null);
  const [themeOpen, setThemeOpen] = useState(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const [heroWidget, setHeroWidget] = useState<SduiWidget | null>(null);
  const [heroDraft, setHeroDraft] = useState<HeroDraft>(EMPTY_HERO_DRAFT);
  const [heroOpen, setHeroOpen] = useState(false);
  const [heroBusy, setHeroBusy] = useState(false);
  const hydrated = useRef(false);
  /** The `${screen}|${district}` document on the canvas; null until the first read completes. */
  const loadedScope = useRef<string | null>(null);
  const publishing = useRef(false);
  const heroSurface = useMemo(() => heroSurfaceFor(screen), [screen]);
  const heroDirty = useMemo(() => {
    const live = heroDraftFromWidget(heroWidget) ?? EMPTY_HERO_DRAFT;
    return JSON.stringify(live) !== JSON.stringify(heroDraft);
  }, [heroDraft, heroWidget]);

  /** Reads the widget plane for the scope: the header theme the app paints and the hero widget. */
  const loadTheme = useCallback(async (scopeScreen: StudioScreen, scopeDistrict: string) => {
    setThemeError(null);
    setThemeNotice(null);
    // Never show or republish the previous surface's hero while this scope is loading.
    setHeroWidget(null);
    setHeroDraft(EMPTY_HERO_DRAFT);
    try {
      const live = await fetchSduiLiveLayout(
        { vertical: scopeScreen, screen: "home", districtId: scopeDistrict },
        // A scope that was never published (Mart ships no sections) has no widget document: that is
        // the answer this read needs, not a 404 that would block the first publish.
        { fresh: true, allowMissing: true },
      );
      const surface = heroSurfaceFor(scopeScreen);
      const liveHero = liveHeroWidget(live.widgets ?? [], surface);
      setHeroWidget(liveHero);
      setHeroDraft(heroDraftFromWidget(liveHero) ?? EMPTY_HERO_DRAFT);
      if (live.headerTheme) {
        setTheme(live.headerTheme);
        return;
      }
      if (!live.published) {
        // The app is painting its shipped header, so the editor starts there and Publish writes this
        // scope's first document. Say so instead of failing, and never pretend it is live.
        setTheme(defaultHeaderThemeFor(scopeScreen));
        setThemeNotice(
          `Nothing is published for ${scopeScreen} yet — this is the default header; Publish makes it live.`,
        );
        return;
      }
      // An empty answer on a published document is a real state the admin must see, not a cue to
      // paint defaults.
      throw new ApiError(0, "sdui_theme_empty", `No header theme is published for ${scopeScreen}.`);
    } catch (cause) {
      // Never invent a theme and never blank the one on screen: surface the real failure and leave
      // the editor showing the last known theme, marked stale by the banner.
      setThemeError(publishError("Header theme unavailable", cause));
    }
  }, []);

  /** Re-reads the published document. Never a store snapshot: a reload must show what the server has. */
  const load = useCallback(
    async (scopeDistrict: string | undefined) => {
      setLoading(true);
      try {
        // Marked before the first await, so a screen or district switch that already started this
        // read does not fetch the same document a second time.
        loadedScope.current = `${screen}|${scopeDistrict ?? ""}`;
        const [res] = await Promise.all([
          fetchSduiHomeSections(screen, "home", scopeDistrict || undefined),
          loadTheme(screen, scopeDistrict || ""),
        ]);
        // The hero banner is a widget now: drop any legacy hero section still stored in an old
        // document so the canvas can never show (or republish) a second hero.
        const loaded = (res.sections as SduiSection[]).filter((section) => !isLegacyHeroSection(section));
        // A scope with no published document answers the shipped layout: say so, never present those
        // rails as if the operator had published them. A district with no document of its own answers
        // the nationwide one, and says that too — publishing here is what gives it one.
        setSectionsPublished(res.sectionsPublished);
        setSectionsInherited(res.sectionsInherited);
        setLoadedVersion(res.version);
        setSections(loaded);
        recordSduiLayoutHome({
          layoutId: res.layoutId,
          locale: res.locale,
          districtId: res.districtId,
          version: res.version,
          sections: loaded,
        });
        // Visibility comes back from the document itself (each section carries `hidden`), not from a
        // session-only set: a reload after publish keeps every hide the admin made.
        setHiddenIds(
          new Set(loaded.filter((section) => section.hidden).map((section) => section.id)),
        );
        setDirty(false);
        setPublishErrorMsg(null);
      } catch (cause) {
        // The scope was not actually loaded: forget the marker so the next render (or a district
        // switch back) retries it instead of treating the failed read as done.
        loadedScope.current = null;
        toast.error(cause instanceof Error ? cause.message : "Could not load the layout");
      } finally {
        setLoading(false);
      }
    },
    [loadTheme, screen],
  );

  useEffect(() => {
    setHeroOpen(false);
  }, [screen]);

  // One effect owns the whole scope (`${screen}|${district}`): every page load, every screen switch
  // and every district switch reads that surface's document from the gateway. The gateway serves one
  // document per (vertical, screen, district), so a mount-only read fetched Main Home's and never
  // Mart's or Food's: their published layouts looked unretrieved and the canvas stayed empty, whose
  // debounced preview then posted `sections: []` and got a 400 back. The scope read also covers the
  // header theme, because load() carries that scope's document, widgets included.
  useEffect(() => {
    const key = `${screen}|${district}`;
    if (loadedScope.current === key) return;
    // The portal store only supplies the very first frame; every later scope is read from the server.
    if (!hydrated.current) {
      hydrated.current = true;
      if (storedSections.length > 0) setSections(storedSections);
    }
    void load(district);
  }, [district, load, screen, storedSections]);

  const changeDistrict = useCallback(
    (value: string) => {
      const next = value === "__all__" ? "" : value;
      setDistrict(next);
      void load(next);
    },
    [load],
  );

  const screenSections = useMemo(
    () => sections.filter((section) => screenOf(section) === screen),
    [sections, screen],
  );
  const selected = useMemo(
    () => sections.find((section) => section.id === selectedId) ?? null,
    [sections, selectedId],
  );

  /** The canvas header: the published theme in the shape PhoneCanvas draws. */
  const headerPreview = useMemo<HeaderPreview | null>(() => {
    if (!theme) return null;
    return {
      backgroundHex: theme.background_hex,
      searchBarBgHex: theme.search_bar_bg_hex,
      statusBarStyle: theme.status_bar_style,
      placeholders: theme.search_placeholders ?? [],
      tiles: (theme.sector_tiles ?? []).map((tile) => ({
        id: tile.id,
        label: tile.label,
        badge: tile.badge ?? "",
        accentHex: tile.accent_hex,
        imageUrl: resolveImage(tile.image_url),
        enabled: tile.enabled,
      })),
    };
  }, [theme]);

  /**
   * The compiled rows behind the draft. `POST /admin/sdui/preview` runs the app's own compile pass
   * over the unsaved arrangement, so an auto rail shows the products it will really ship. It is
   * debounced because every edit re-renders the draft, and a failure falls back to pinned rows only —
   * the canvas never substitutes sample products for live data.
   */
  const [compiled, setCompiled] = useState<SduiPreviewSection[]>([]);
  useEffect(() => {
    // An empty draft has nothing to compile: the gateway refuses one (`len(sections) == 0` →
    // "invalid layout sections"), so every empty re-render answered a 400 and dropped the rows.
    // Ask nothing, and draw the pinned rows the canvas already falls back to.
    const authored = screenSections.length > 0;
    if (!authored) setCompiled((current) => (current.length === 0 ? current : []));
    let cancelled = false;
    const handle = authored
      ? setTimeout(() => {
          previewSduiSections(screenSections, { district: district || undefined })
            .then((res) => {
              if (!cancelled) setCompiled(res.sections);
            })
            .catch(() => {
              if (!cancelled) setCompiled([]);
            });
        }, 600)
      : undefined;
    return () => {
      cancelled = true;
      if (handle !== undefined) clearTimeout(handle);
    };
  }, [screenSections, district]);

  /** What every section draws: the compiled live rows, or the pinned rows when preview is unavailable. */
  const sectionData = useMemo<Record<string, CanvasSectionData>>(() => {
    const liveById = new Map(liveProducts.data.map((row) => [row.productId, row]));
    const compiledById = new Map(compiled.map((row) => [row.id, row]));
    const out: Record<string, CanvasSectionData> = {};
    for (const section of screenSections) {
      const live = compiledById.get(section.id);
      if (live) {
        out[section.id] = {
          products: (live.products ?? []).map((product) => ({
            id: product.id,
            name: product.name,
            imageUrl: resolveImage(product.image ?? undefined) ?? null,
            // The compiled product carries `price`/`originalPrice` in rupees; the canvas formats paisa.
            pricePaisa: Math.round(product.price * 100),
            mrpPaisa:
              product.originalPrice == null ? null : Math.round(product.originalPrice * 100),
            unit: [product.netQty, product.netUnit].filter(Boolean).join(" ") || null,
          })),
          stores: (live.stores ?? []).map((store) => ({
            id: store.id,
            name: store.name,
            coverUrl: resolveImage(store.coverImage ?? undefined) ?? null,
            rating: store.rating ?? null,
            eta: store.deliveryTime ?? null,
            distance: store.distance ?? null,
          })),
          // A dish rail resolves directory.menus rows; the canvas draws the same wide Food
          // dish card the customer screens use, so an empty or mis-scoped rail is visible here.
          dishes: (live.dishes ?? []).map((dish) => ({
            id: dish.id,
            name: dish.name,
            restaurant: dish.venue ?? "",
            imageUrl: resolveImage(dish.image ?? undefined) ?? null,
            pricePaisa: Math.round(dish.price * 100),
            mrpPaisa:
              dish.originalPrice == null ? null : Math.round(dish.originalPrice * 100),
            isVeg: dish.isVeg ?? null,
            sectionName: dish.sectionName ?? null,
            subCategoryName: dish.subCategoryName ?? null,
            inStock: dish.inStock !== false,
          })),
          source: "live",
        };
        continue;
      }
      const pinned = (section.productIds ?? [])
        .map((id) => ({ id, row: liveById.get(id) }))
        .filter((entry): entry is { id: string; row: (typeof liveProducts.data)[number] } =>
          Boolean(entry.row),
        )
        .map(({ id, row }) => ({
          id,
          name: row.name,
          imageUrl: resolveImage(row.imageUrl) ?? null,
          pricePaisa: row.pricePaisa,
          mrpPaisa: null,
          unit: null,
        }));
      out[section.id] =
        pinned.length > 0
          ? { products: pinned, stores: [], dishes: [], source: "pinned" }
          : EMPTY_SECTION;
    }
    return out;
  }, [compiled, liveProducts.data, screenSections]);

  const markDirty = useCallback(() => setDirty(true), []);

  const patchSection = useCallback(
    (id: string, patch: Partial<SduiSection>) => {
      setSections((current) =>
        current.map((section) => (section.id === id ? { ...section, ...patch } : section)),
      );
      markDirty();
    },
    [markDirty],
  );

  const addSection = useCallback(
    (kind: SectionKind) => {
      setSections((current) => {
        // The surface prefix is applied inside makeSection, so a second rail of the same kind on
        // Mart gets `martRail2` (not a duplicate `martRail1` the publish endpoint rejects).
        const created = makeSection(kind, current, screen);
        setSelectedId(created.id);
        return appendForScreen(current, created);
      });
      markDirty();
    },
    [markDirty, screen],
  );

  const move = useCallback(
    (id: string, direction: -1 | 1) => {
      setSections((current) => moveWithinScreen(current, screen, id, direction));
      markDirty();
    },
    [markDirty, screen],
  );

  const duplicate = useCallback(
    (id: string) => {
      setSections((current) => {
        const index = current.findIndex((section) => section.id === id);
        if (index < 0) return current;
        const source = current[index]!;
        let copy = 1;
        let newId = `${source.id}-copy`;
        while (current.some((section) => section.id === newId)) {
          copy += 1;
          newId = `${source.id}-copy${copy}`;
        }
        const clone: SduiSection = { ...cloneSection(source), id: newId, title: `${source.title} (copy)` };
        const next = [...current];
        next.splice(index + 1, 0, clone);
        setSelectedId(newId);
        return next;
      });
      markDirty();
    },
    [markDirty],
  );

  const remove = useCallback(
    (id: string) => {
      setSections((current) => current.filter((section) => section.id !== id));
      setHiddenIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      if (selectedId === id) setSelectedId(null);
      markDirty();
    },
    [markDirty, selectedId],
  );

  const toggleVisible = useCallback(
    (id: string) => {
      setHiddenIds((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [],
  );

  /**
   * Publishes this screen's sections: the stored header theme and the live hero widget ride the
   * same document, so one POST writes one version and a reload can never pair new rails with an old
   * hero. The hero itself is authored through the dedicated Hero banner editor.
   */
  const publishLayout = useCallback(
    async (publishable: SduiSection[], scopeDistrict: string | undefined, idempotencyKey: string) => {
      // Carry the live widgets and header theme when the editor has not loaded them (a transient
      // read failure must not wipe a live hero or repaint the header with a default).
      const live = await fetchSduiLiveLayout(
        { vertical: screen, screen: "home", districtId: scopeDistrict ?? "" },
        { fresh: true, allowMissing: true },
      );
      const hero = heroWidget ?? liveHeroWidget(live.widgets ?? [], heroSurface);
      const otherWidgets = (live.widgets ?? []).filter((w) => w.type !== "HERO_PROMO_BANNER");
      const payload: SduiLayoutPayload = {
        schema_version: SDUI_SCHEMA_VERSION,
        // This scope's first publish has no live document to carry a theme from: ship the default the
        // editor is showing, so the publish is a valid document instead of an abort.
        header_theme: theme ?? live.headerTheme ?? defaultHeaderThemeFor(screen),
        widgets: [...(hero ? [hero] : []), ...otherWidgets],
      };
      const check = validateLayout(payload);
      if (!check.data) throw new Error(check.issues[0]?.message ?? "Layout is invalid");
      // The sections ride the same document as the hero and the header: one POST, one version.
      return publishSduiLayout({
        vertical: screen,
        screen: "home",
        districtId: scopeDistrict ?? "",
        payload: { ...check.data, sections: publishable },
        note: "SDUI Studio: header theme + sections",
        idempotencyKey,
        // The version this canvas was built from: the gateway refuses a document written against a
        // copy another admin has since replaced, so a save never erases their publish.
        baseVersionNum: loadedVersion,
      });
    },
    [heroSurface, heroWidget, loadedVersion, screen, theme],
  );

  /** Publishes the Hero banner editor's poster as the surface's canonical widget. */
  const saveHero = useCallback(async () => {
    const surface = heroSurface;
    const idempotencyKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setHeroBusy(true);
    try {
      // Preserve the live header theme and any non-hero widgets; the hero save edits one widget.
      const live = await fetchSduiLiveLayout(
        { vertical: screen, screen: "home", districtId: district },
        { fresh: true, allowMissing: true },
      );
      const base: SduiLayoutPayload = {
        schema_version: SDUI_SCHEMA_VERSION,
        header_theme: theme ?? live.headerTheme ?? defaultHeaderThemeFor(screen),
        widgets: (live.widgets ?? []).filter((w) => w.type !== "HERO_PROMO_BANNER"),
      };
      const next = withHero(base, surface, heroDraft);
      const check = validateLayout(next);
      if (!check.data) {
        toast.error(check.issues[0]?.message ?? "Hero is invalid");
        return;
      }
      const published = await publishSduiLayout({
        vertical: screen,
        screen: "home",
        districtId: district,
        payload: check.data,
        note: `${surface.label} hero banner`,
        idempotencyKey,
        baseVersionNum: loadedVersion,
      });
      const widget = check.data.widgets.find((w) => w.type === "HERO_PROMO_BANNER") ?? null;
      setHeroWidget(widget);
      setHeroDraft(heroDraftFromWidget(widget) ?? EMPTY_HERO_DRAFT);
      setLoadedVersion(published.versionNum);
      setSectionsPublished(true);
      setSectionsInherited(false);
      setHeroOpen(false);
      toast.success(`Hero published · v${published.versionNum}`);
    } catch (cause) {
      toast.error(publishError("Hero publish failed", cause));
    } finally {
      setHeroBusy(false);
    }
  }, [district, heroDraft, heroSurface, loadedVersion, screen, theme]);

  /** Removes the surface's hero widget (header theme and sections stay untouched). */
  const clearHero = useCallback(async () => {
    if (!heroWidget) return;
    const idempotencyKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setHeroBusy(true);
    try {
      const live = await fetchSduiLiveLayout(
        { vertical: screen, screen: "home", districtId: district },
        { fresh: true, allowMissing: true },
      );
      const base: SduiLayoutPayload = {
        schema_version: SDUI_SCHEMA_VERSION,
        header_theme: theme ?? live.headerTheme ?? defaultHeaderThemeFor(screen),
        widgets: live.widgets ?? [],
      };
      const next = withoutHero(base, heroSurface);
      const check = validateLayout(next);
      if (!check.data) {
        toast.error(check.issues[0]?.message ?? "Could not clear the hero");
        return;
      }
      const published = await publishSduiLayout({
        vertical: screen,
        screen: "home",
        districtId: district,
        payload: check.data,
        note: `${heroSurface.label} hero removed`,
        idempotencyKey,
        baseVersionNum: loadedVersion,
      });
      setHeroWidget(null);
      setHeroDraft(EMPTY_HERO_DRAFT);
      setLoadedVersion(published.versionNum);
      setSectionsPublished(true);
      setSectionsInherited(false);
      setHeroOpen(false);
      toast.success(`Hero removed · v${published.versionNum}`);
    } catch (cause) {
      toast.error(publishError("Hero removal failed", cause));
    } finally {
      setHeroBusy(false);
    }
  }, [district, heroSurface, heroWidget, loadedVersion, screen, theme]);

  /** Publishes the header theme back onto the same widget document the hero lives in. */
  const saveTheme = useCallback(
    async (next: SduiHeaderTheme) => {
      setThemeBusy(true);
      try {
        const live = await fetchSduiLiveLayout(
          { vertical: screen, screen: "home", districtId: district },
          // A header theme can be the first thing published for a scope, so this pre-read may find no
          // document: keep the live widgets when there are any, and publish none when there are not.
          { fresh: true, allowMissing: true },
        );
        // An empty widget list is valid: the header theme can ship before any hero poster exists.
        const payload: SduiLayoutPayload = {
          schema_version: SDUI_SCHEMA_VERSION,
          header_theme: next,
          widgets: live.widgets,
        };
        const check = validateLayout(payload);
        if (!check.data) {
          throw new Error(check.issues[0]?.message ?? "Header theme is invalid");
        }
        await publishSduiLayout({
          vertical: screen,
          screen: "home",
          districtId: district,
          payload: check.data,
          note: "SDUI Studio: header theme",
          // The header theme rides the same document the canvas loaded, so the same precondition
          // applies: a theme save cannot overwrite a rails publish that landed after the load.
          baseVersionNum: loadedVersion,
        });
        setTheme(next);
        setThemeOpen(false);
        toast.success("Header theme published");
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : "Header publish failed");
      } finally {
        setThemeBusy(false);
      }
    },
    [district, loadedVersion, screen],
  );

  const publish = useCallback(async () => {
    if (publishing.current) return;
    if (sections.length === 0) {
      toast.error("Nothing to publish");
      return;
    }
    publishing.current = true;
    setBusy(true);
    setPublishErrorMsg(null);
    // One key for this click, sent on both writes: a retried submission is answered from the first
    // write instead of publishing twice.
    const idempotencyKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      // Hidden sections ship with `hidden: true` instead of being dropped, so the visibility toggle
      // survives the reload that follows a publish. Legacy hero sections are never republished:
      // the hero banner is a widget.
      //
      // Only this surface's sections are published into this surface's document: a Mart publish must
      // never rewrite the Main Home section list (and vice versa), so each screen owns its own plane.
      const publishable = sections
        .filter((section) => screenOf(section) === screen && !isLegacyHeroSection(section))
        .map((section) => ({ ...section, hidden: hiddenIds.has(section.id) }));
      // One write: sections, header theme and widgets are one Postgres document, so this POST is the
      // publish. Two writes could leave the new sections beside the old slides.
      let published: Awaited<ReturnType<typeof publishLayout>>;
      try {
        published = await publishLayout(publishable, district || undefined, idempotencyKey);
        console.info("[sdui] POST /admin/sdui/layouts/publish", {
          district: district || "",
          versionId: published.id,
          versionNum: published.versionNum,
          schemaVersion: published.schemaVersion,
          widgets: published.payload?.widgets.length ?? null,
          sections: published.payload?.sections?.length ?? null,
        });
      } catch (cause) {
        // The gateway's status and error body go straight to the banner and toast: no silent failure.
        const message = publishError("Publish failed", cause);
        setPublishErrorMsg(message);
        toast.error(message);
        // A 409 means another admin published this scope after this canvas was loaded. Never reload
        // here: that would throw away the edit the operator is looking at. The banner says what is
        // live, and Reload (an explicit click) is what shows it.
        return;
      }
      setDirty(false);
      setPublishErrorMsg(null);
      // Re-read the scope we just wrote: the canvas must show the document the gateway now serves,
      // not the request we sent. This is the check that a publish actually stuck.
      await load(district);
      // A replayed click answers the version the first click wrote: saying "Published v…" again
      // would announce a version that was never created.
      if (published.duplicate) {
        toast.info(
          `Already published as v${published.versionNum}${district ? ` · ${district}` : ""} — nothing was written twice.`,
        );
        return;
      }
      toast.success(
        `Published ${publishable.length} sections · v${published.versionNum}${district ? ` · ${district}` : ""}`,
      );
    } finally {
      publishing.current = false;
      setBusy(false);
    }
  }, [district, hiddenIds, load, publishLayout, screen, sections]);

  const reset = useCallback(async () => {
    setBusy(true);
    try {
      const res = await resetSduiHomeSections(screen, "home", district || undefined);
      const restored = res.sections as SduiSection[];
      setSections(restored);
      setSectionsPublished(res.sectionsPublished);
      setSectionsInherited(res.sectionsInherited);
      setLoadedVersion(res.version);
      recordSduiLayoutHome({
        layoutId: res.layoutId,
        locale: res.locale,
        districtId: res.districtId,
        version: res.version,
        sections: restored,
      });
      setHiddenIds(new Set());
      setDirty(false);
      toast.success("Restored the shipped layout");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Reset failed");
    } finally {
      setBusy(false);
      setResetOpen(false);
    }
  }, [district, screen]);

  return (
    <div className="space-y-4">
      <SuperHubTabs hub="app-look" />

      <PageHeader title="Home Layout" description="Order the native widgets and publish once." />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
        <div className="flex rounded-md bg-muted p-0.5">
          {STUDIO_SCREENS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              onClick={() => setScreen(entry.key)}
              className={cn(
                "inline-flex h-[36px] items-center rounded px-3 text-sm transition",
                screen === entry.key
                  ? "bg-background font-medium"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>

        <Select value={district || "__all__"} onValueChange={changeDistrict}>
          <SelectTrigger className="h-[36px] w-48">
            <SelectValue placeholder="All districts" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">All districts (global)</SelectItem>
            {districts.map((row) => (
              <SelectItem key={row.districtCode} value={row.districtCode}>
                {row.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button type="button" variant="outline" size="sm" onClick={() => setThemeOpen(true)}>
          <Palette className="mr-2 h-4 w-4" />
          Header &amp; tiles
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setHeroOpen(true)}>
          <ImagePlus className="mr-2 h-4 w-4" />
          Hero banner{heroWidget ? "" : " · unset"}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setDrawerOpen(true)}>
          Version history
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void load(district)}>
          <RefreshCw className="mr-2 h-4 w-4" />
          Reload
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setResetOpen(true)}>
          <Undo2 className="mr-2 h-4 w-4" />
          Reset to shipped
        </Button>

        <div className="ml-auto flex items-center gap-2">
          {themeNotice ? (
            <p className="max-w-md text-xs text-muted-foreground">{themeNotice}</p>
          ) : null}
          {themeError ? (
            <p role="alert" className="max-w-md text-xs text-destructive">
              {themeError}
            </p>
          ) : null}
          {publishErrorMsg ? (
            <p role="alert" className="max-w-md text-xs text-destructive">
              {publishErrorMsg}
            </p>
          ) : null}
          {dirty ? (
            <span className="text-xs font-medium text-amber-600">Unpublished changes</span>
          ) : (
            <span className="text-xs text-muted-foreground">In sync</span>
          )}
          <Button type="button" onClick={() => void publish()} disabled={busy || loading || publishing.current}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-2 h-4 w-4" />
            )}
            Publish Live
          </Button>
        </div>
      </div>

      {sectionsPublished ? null : (
        <p className="rounded-md border border-dashed bg-muted/40 p-2 text-xs text-muted-foreground">
          Nothing is published for this scope yet, so the app is serving the shipped layout. Publish to
          make this document the live one.
        </p>
      )}

      {sectionsPublished && sectionsInherited ? (
        <p className="rounded-md border border-dashed bg-muted/40 p-2 text-xs text-muted-foreground">
          {district} has no layout of its own, so this is the nationwide document. Publishing here
          gives that district its own.
        </p>
      ) : null}

      {/* 3 panes */}
      <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)_340px]">
        <SectionCard title="Widgets" className="h-fit">
          <WidgetPalette activeKind={selected?.kind ?? null} onAdd={addSection} />
          <p className="mt-3 text-[11px] text-muted-foreground">
            Geometry is locked to each native widget; the inspector edits content, data source and the
            preset knobs the app reads (grid columns, nearby radius).
          </p>
        </SectionCard>

        <SectionCard
          title={STUDIO_SCREENS.find((entry) => entry.key === screen)?.label ?? "Main Home"}
          description={`${screenSections.length} sections${district ? ` · ${district}` : " · global"}`}
        >
          {loading ? (
            <p className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading layout…
            </p>
          ) : (
            <PhoneCanvas
              sections={screenSections}
              selectedId={selectedId}
              hiddenIds={[...hiddenIds]}
              header={headerPreview}
              sectionData={sectionData}
              onSelect={setSelectedId}
              onMove={(id, delta) => move(id, delta > 0 ? 1 : -1)}
              onToggleHidden={toggleVisible}
              onDuplicate={duplicate}
              onRemove={remove}
            />
          )}
        </SectionCard>

        <SectionCard title="Section" className="min-h-[600px]" bodyClassName="p-0">
          <SectionInspector
            section={selected}
            leaves={leaves}
            productOptions={productOptions}
            storeOptions={storeOptions}
            vertical={screen}
            onPatch={(patch) => {
              if (!selected) return;
              patchSection(selected.id, patch);
            }}
            onAddLeaf={(leafId) => {
              if (!selected) return;
              const current = selected.taxonomyCategoryIds ?? [];
              if (current.includes(leafId)) return;
              patchSection(selected.id, { taxonomyCategoryIds: [...current, leafId] });
            }}
            onRemoveLeaf={(leafId) => {
              if (!selected) return;
              patchSection(selected.id, {
                taxonomyCategoryIds: (selected.taxonomyCategoryIds ?? []).filter(
                  (value) => value !== leafId,
                ),
              });
            }}
          />
        </SectionCard>
      </div>

      <HeroBannerEditor
        open={heroOpen}
        onOpenChange={setHeroOpen}
        surface={heroSurface}
        draft={heroDraft}
        liveWidget={heroWidget}
        saving={heroBusy}
        dirty={heroDirty}
        onChange={(patch) => setHeroDraft((current) => ({ ...current, ...patch }))}
        onPublish={() => void saveHero()}
        onClear={() => void clearHero()}
      />

      <HeaderThemeEditor
        open={themeOpen}
        onOpenChange={setThemeOpen}
        theme={theme}
        scopeLabel={`${screen} · ${district || "global"}`}
        saving={themeBusy}
        onSave={(next) => void saveTheme(next)}
      />

      <VersionDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        vertical={screen}
        screen="home"
        districtId={district}
        onRolledBack={() => toast.success("Hero layout rolled back")}
      />

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore the shipped layout?</AlertDialogTitle>
            <AlertDialogDescription>
              Replaces every section of this scope ({district || "global"}) with the built-in Main Home
              layout. District overrides are written as their own document.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void reset()}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
