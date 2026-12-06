"use client";

// Super Admin · App layout — the 3-pane SDUI Studio.
//
// Left: the locked native widget palette. Centre: the 375px phone canvas with the header the app
// pins and the ordered section stack. Right: the locked-preset inspector for the selected section.
// Publishing writes the section plane (PUT /admin/sdui/home, the document the app's Home feeds are
// compiled from) and, only when a hero poster was uploaded here, the widget plane
// (POST /admin/sdui/layouts/publish) so the app's hero changes in the same release.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import {
  PhoneCanvas,
  type HeaderPreview,
  type ProductPreview,
} from "@/components/sdui/studio/PhoneCanvas";
import { HeaderThemeEditor } from "@/components/sdui/studio/HeaderThemeEditor";
import { SectionInspector } from "@/components/sdui/studio/SectionInspector";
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
import { useCategoryTree, useDistricts, useLiveProducts, useSduiLayouts } from "@/lib/api/hooks";
import { recordSduiLayoutHome } from "@/lib/api";
import {
  fetchSduiHomeSections,
  fetchSduiLiveLayout,
  publishSduiLayout,
  resetSduiHomeSections,
  saveSduiHomeSections,
} from "@/lib/api/sduiLayouts";
import {
  SDUI_SCHEMA_VERSION,
  type SduiHeaderTheme,
  type SduiLayoutPayload,
  validateLayout,
} from "@/lib/sdui/layoutSchema";
import {
  BANNER_SURFACES,
  type BannerDraft,
  EMPTY_BANNER_DRAFT,
  draftFromWidget,
  withBanner,
} from "@/lib/sdui/banners";
import {
  STUDIO_SCREENS,
  type StudioScreen,
  WIDGET_PALETTE,
  appendForScreen,
  cloneSection,
  makeSection,
  moveWithinScreen,
  screenOf,
} from "@/lib/sdui/studio";
import { cn } from "@/lib/utils";
import type { SduiSection } from "@/data/types";

const SURFACE_BY_SCREEN: Record<StudioScreen, (typeof BANNER_SURFACES)[number]["key"]> = {
  home: "HOME",
  mart: "MART",
  food: "FOOD",
  pharma: "PHARMA",
};

export default function SuperSduiStudio() {
  const storedLayouts = useSduiLayouts({ layoutId: "home" });
  const storedSections = useMemo(
    () => storedLayouts[0]?.sections ?? [],
    [storedLayouts],
  );
  const districts = useDistricts();
  const leaves = useCategoryTree("MART");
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
  // District targeting in the inspector picks from the same live district list the app resolves.
  const districtOptions = useMemo(
    () => districts.map((row) => ({ code: row.districtCode, name: row.name })),
    [districts],
  );

  const [screen, setScreen] = useState<StudioScreen>("home");
  const [district, setDistrict] = useState("");
  const [sections, setSections] = useState<SduiSection[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [heroDirty, setHeroDirty] = useState(false);
  // Which hero slide the studio should publish: the one a poster was most recently attached to.
  // The header widget carries exactly one image, so publishing slide 0 regardless of the slide the
  // admin just edited is how an uploaded poster never reached the app.
  const [heroSlideIndex, setHeroSlideIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [theme, setTheme] = useState<SduiHeaderTheme | null>(null);
  const [themeOpen, setThemeOpen] = useState(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const hydrated = useRef(false);
  const themeScope = useRef("");

  /** Reads the widget plane for the scope: the header theme the app paints and the hero widgets. */
  const loadTheme = useCallback(async (scopeScreen: StudioScreen, scopeDistrict: string) => {
    try {
      const live = await fetchSduiLiveLayout(
        { vertical: scopeScreen, screen: "home", districtId: scopeDistrict },
        { fresh: true },
      );
      setTheme(live.headerTheme ?? null);
    } catch {
      // The empty state is the honest one: the canvas says no header theme is published, and the
      // editor starts from defaults instead of inventing a theme the app will never render.
      setTheme(null);
    }
  }, []);

  /** Re-reads the published document. Never a store snapshot: a reload must show what the server has. */
  const load = useCallback(
    async (scopeDistrict: string | undefined) => {
      setLoading(true);
      try {
        themeScope.current = `${screen}|${scopeDistrict ?? ""}`;
        const [res] = await Promise.all([
          fetchSduiHomeSections(scopeDistrict || undefined),
          loadTheme(screen, scopeDistrict || ""),
        ]);
        setSections(res.sections as SduiSection[]);
        recordSduiLayoutHome({
          layoutId: res.layoutId,
          locale: res.locale,
          version: res.version,
          sections: res.sections as SduiSection[],
        });
        setHiddenIds(new Set());
        setDirty(false);
        setHeroDirty(false);
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : "Could not load the layout");
      } finally {
        setLoading(false);
      }
    },
    [loadTheme, screen],
  );

  // Every page load/reload reads the section plane and the live widget plane, so a publish can never
  // be undone by a stale portal-store snapshot. The store only supplies the first frame meanwhile.
  useEffect(() => {
    if (hydrated.current) return;
    hydrated.current = true;
    if (storedSections.length > 0) setSections(storedSections);
    void load("");
  }, [load, storedSections]);

  const changeDistrict = useCallback(
    (value: string) => {
      const next = value === "__all__" ? "" : value;
      setDistrict(next);
      void load(next);
    },
    [load],
  );

  // A screen or district switch reads that scope's widget plane; load() already covers the scope it
  // fetched, so the duplicate is skipped instead of paying for two identical gateway reads.
  useEffect(() => {
    const key = `${screen}|${district}`;
    if (themeScope.current === key) return;
    themeScope.current = key;
    void loadTheme(screen, district);
  }, [district, loadTheme, screen]);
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
        enabled: tile.enabled,
      })),
    };
  }, [theme]);

  /** Live catalog rows keyed by product id, so a pinned card previews its real media and price. */
  const productPreview = useMemo<Record<string, ProductPreview>>(() => {
    const map: Record<string, ProductPreview> = {};
    for (const row of liveProducts.data) {
      map[row.productId] = {
        name: row.name,
        imageUrl: row.imageUrl,
        pricePaisa: row.pricePaisa,
      };
    }
    return map;
  }, [liveProducts.data]);

  const markDirty = useCallback(() => setDirty(true), []);

  const patchSection = useCallback(
    (id: string, patch: Partial<SduiSection>) => {
      setSections((current) =>
        current.map((section) => (section.id === id ? { ...section, ...patch } : section)),
      );
      if (patch.banners) setHeroDirty(true);
      markDirty();
    },
    [markDirty],
  );

  const addSection = useCallback(
    (kind: (typeof WIDGET_PALETTE)[number]["key"]) => {
      setSections((current) => {
        const created = makeSection(kind, current);
        const withScreenId =
          screen === "home"
            ? created
            : { ...created, id: `${screen}${created.id.charAt(0).toUpperCase()}${created.id.slice(1)}` };
        setSelectedId(withScreenId.id);
        return appendForScreen(current, withScreenId);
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

  /** Publishes the hero poster to the widget plane, preserving every other widget and the header theme. */
  const publishHero = useCallback(
    async (scopeDistrict: string | undefined) => {
      const surface = BANNER_SURFACES.find((row) => row.key === SURFACE_BY_SCREEN[screen]);
      const hero = screenSections.find(
        (section) => section.kind === "heroCarousel" && !hiddenIds.has(section.id),
      );
      // The most recently attached slide wins; slide 0 stays the fallback (see onPosterAttached).
      const slide = hero?.banners?.[heroSlideIndex] ?? hero?.banners?.[0];
      const imageUrl = slide?.imageUrl;
      if (!surface) throw new Error("This screen has no hero banner surface.");
      if (!imageUrl) throw new Error("Add a hero poster before publishing — the header is stored with it.");
      const live = await fetchSduiLiveLayout(
        { vertical: screen, screen: "home", districtId: scopeDistrict ?? "" },
        { fresh: true },
      );
      const existing = live.widgets.find((widget) => widget.widget_id === surface.widgetId);
      const draft: BannerDraft = {
        ...(draftFromWidget(existing) ?? EMPTY_BANNER_DRAFT),
        imageUrl,
      };
      const base: SduiLayoutPayload = {
        schema_version: "1.2",
        header_theme: live.headerTheme,
        widgets: live.widgets,
      };
      const payload = withBanner(base, surface, draft);
      const check = validateLayout(payload);
      if (!check.data) {
        throw new Error(check.issues[0]?.message ?? "Hero layout is invalid");
      }
      await publishSduiLayout({
        vertical: screen,
        screen: "home",
        districtId: scopeDistrict ?? "",
        payload: check.data,
        note: "SDUI Studio: hero poster",
      });
    },
    [heroSlideIndex, hiddenIds, screen, screenSections],
  );

  /** Publishes the header theme back onto the same widget document the hero lives in. */
  const saveTheme = useCallback(
    async (next: SduiHeaderTheme) => {
      setThemeBusy(true);
      try {
        const live = await fetchSduiLiveLayout(
          { vertical: screen, screen: "home", districtId: district },
          { fresh: true },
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
    [district, screen],
  );

  const publish = useCallback(async () => {
    if (sections.length === 0) {
      toast.error("Nothing to publish");
      return;
    }
    setBusy(true);
    try {
      const publishable = sections.filter((section) => !hiddenIds.has(section.id));
      const res = await saveSduiHomeSections(publishable, {
        district: district || undefined,
        locale: "en",
      });
      if (heroDirty) await publishHero(district || undefined);
      const saved = res.sections as SduiSection[];
      setSections(saved);
      recordSduiLayoutHome({
        layoutId: res.layoutId,
        locale: res.locale,
        version: res.version,
        sections: saved,
      });
      setDirty(false);
      setHeroDirty(false);
      toast.success(
        `Published ${publishable.length} sections · v${res.version}${district ? ` · ${district}` : ""}`,
      );
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Publish failed");
    } finally {
      setBusy(false);
    }
  }, [district, heroDirty, hiddenIds, publishHero, sections]);

  const reset = useCallback(async () => {
    setBusy(true);
    try {
      const res = await resetSduiHomeSections(district || undefined);
      const restored = res.sections as SduiSection[];
      setSections(restored);
      recordSduiLayoutHome({
        layoutId: res.layoutId,
        locale: res.locale,
        version: res.version,
        sections: restored,
      });
      setHiddenIds(new Set());
      setDirty(false);
      setHeroDirty(false);
      toast.success("Restored the shipped Main Home layout");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Reset failed");
    } finally {
      setBusy(false);
      setResetOpen(false);
    }
  }, [district]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="App layout"
        description="Server-driven studio: order the native widgets, edit their locked presets, publish once."
      />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
        <div className="flex rounded-md bg-muted p-0.5">
          {STUDIO_SCREENS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              onClick={() => setScreen(entry.key)}
              className={cn(
                "rounded px-3 py-1.5 text-sm transition",
                screen === entry.key
                  ? "bg-background font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>

        <Select value={district || "__all__"} onValueChange={changeDistrict}>
          <SelectTrigger className="w-48">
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
          {dirty ? (
            <span className="text-xs font-medium text-amber-600">Unpublished changes</span>
          ) : (
            <span className="text-xs text-muted-foreground">In sync</span>
          )}
          <Button type="button" onClick={() => void publish()} disabled={busy || loading}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-2 h-4 w-4" />
            )}
            Publish Live
          </Button>
        </div>
      </div>

      {/* 3 panes */}
      <div className="grid gap-4 lg:grid-cols-[200px_minmax(0,1fr)_340px]">
        <SectionCard title="Widgets" className="h-fit">
          <div className="space-y-1.5">
            {WIDGET_PALETTE.map((widget) => (
              <button
                key={widget.key}
                type="button"
                onClick={() => addSection(widget.key)}
                className="flex w-full items-start gap-2 rounded-md border border-dashed px-2 py-1.5 text-left text-xs transition hover:border-primary hover:bg-muted"
                title={widget.hint}
              >
                <Plus className="mt-0.5 h-3 w-3 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{widget.label}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {widget.hint}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <p className="mt-3 text-[11px] text-muted-foreground">
            Geometry is locked to each native widget — the inspector edits content and data source,
            never the preset shape.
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
              productPreview={productPreview}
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
            districts={districtOptions}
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
            onPosterAttached={setHeroSlideIndex}
          />
        </SectionCard>
      </div>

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
