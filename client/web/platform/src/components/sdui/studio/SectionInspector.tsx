"use client";

// Right pane of the SDUI Studio: the inspector for the section selected on the phone canvas. Every
// control writes to the draft only; the toolbar publishes. Geometry (columns, ratio, card width) is
// displayed read-only because it is the native preset, not an authoring choice.
//
// Controls are gated by widget kind, not by what happens to be loaded: only the data-driven kinds
// (productRail / audienceGrid / chipGrid / storeRail / geoRail) own a data source, a row limit and a
// sub-category picker. A hero owns a slide manager; an ad plane owns placement and a slide cap.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import type { SduiBanner, SduiSection } from "@/data/types";
import type { CategoryRow } from "@/lib/api";
import { uploadSduiPoster } from "@/lib/api/sduiLayouts";
import {
  DATA_SOURCE_MODES,
  type DataSourceMode,
  KIND_LABELS,
  SORT_MODES,
  gridColumns,
  isAdPlane,
  isDataDriven,
  isHero,
  isImageOnly,
  isStoreRail,
  kindOf,
  modeOf,
  numberPreset,
  presetOf,
  withMode,
} from "@/lib/sdui/studio";
import { PosterCropper } from "@/components/sdui/PosterCropper";
import { resolveImage } from "@/lib/media/productImages";
import { ProductPicker, type ProductPickerOption } from "@/components/patterns/ProductPicker";
import { StorePicker, type StorePickerOption } from "@/components/sdui/studio/StorePicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SDUI_ROUTE_PRESETS, isValidSduiRoute, validateSection } from "@/lib/sdui/layoutSchema";
import { cn } from "@/lib/utils";

export interface DistrictOption {
  code: string;
  name: string;
}

interface Props {
  section: SduiSection | null;
  leaves: CategoryRow[];
  productOptions: ProductPickerOption[];
  storeOptions: StorePickerOption[];
  districts: DistrictOption[];
  onPatch: (patch: Partial<SduiSection>) => void;
  onRemoveLeaf: (leafId: string) => void;
  onAddLeaf: (leafId: string) => void;
}

const ACCENT_SWATCHES = ["#1627E9", "#F25C3D", "#0F766E", "#8B5CF6", "#C2410C", "#111827"];

// The gateway keys the stored object by Content-Type; only these three are accepted end to end.
const POSTER_IMAGE_TYPES = /^image\/(webp|jpeg|png)$/i;

const AD_PLACEMENTS = [
  { key: "HOME_TOP", label: "Home · top" },
  { key: "HOME_MID", label: "Home · mid-feed" },
];

/** newBannerId keeps slide ids unique under the section so an add never collides with a stored one. */
function newBannerId(section: SduiSection): string {
  const taken = new Set((section.banners ?? []).map((banner) => banner.id));
  let index = taken.size + 1;
  let id = `${section.id}-slide-${index}`;
  while (taken.has(id)) {
    index += 1;
    id = `${section.id}-slide-${index}`;
  }
  return id;
}

/** clockValue trims a stored "HH:MM" to what <input type="time"> accepts. */
function clockValue(value: string | undefined): string {
  return value && /^\d{2}:\d{2}$/.test(value) ? value : "";
}

export function SectionInspector({
  section,
  leaves,
  productOptions,
  storeOptions,
  districts,
  onPatch,
  onRemoveLeaf,
  onAddLeaf,
}: Props) {
  const [leafQuery, setLeafQuery] = useState("");
  const [districtQuery, setDistrictQuery] = useState("");
  const [cropOpen, setCropOpen] = useState(false);
  const [cropSlide, setCropSlide] = useState<number | null>(null);
  const [cropSource, setCropSource] = useState<{ file: File; url: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** Custom-route mode for the CTA: "preset" follows the select, "custom" reveals the free-text field. */
  const [routeMode, setRouteMode] = useState<"preset" | "custom">("preset");
  const [routeDraft, setRouteDraft] = useState("");
  const [jsonDraft, setJsonDraft] = useState("");
  const [jsonEditing, setJsonEditing] = useState(false);
  const [jsonIssues, setJsonIssues] = useState<{ path: string; message: string }[]>([]);

  // Selecting another section drops the per-section edit state, so a custom route or a half-typed
  // JSON body never leaks from the previous section.
  useEffect(() => {
    setRouteMode("preset");
    setRouteDraft("");
    setJsonEditing(false);
    setJsonIssues([]);
  }, [section?.id]);
  const fileRef = useRef<HTMLInputElement>(null);

  const kind = section ? kindOf(section) : null;
  const leavesById = useMemo(() => new Map(leaves.map((row) => [row.id, row])), [leaves]);
  const pickedLeaves = section?.taxonomyCategoryIds ?? [];
  // IST selling windows. ActiveWindows replaces the single ActiveFrom/ActiveTo pair; a section authored
  // with the old pair opens as one window, so the first edit never loses its schedule.
  const windows: { start: string; end: string }[] = section?.activeWindows?.length
    ? section.activeWindows
    : section?.activeFrom || section?.activeTo
      ? [{ start: section?.activeFrom || "00:00", end: section?.activeTo || "23:59" }]
      : [];
  const patchWindows = (next: { start: string; end: string }[]) =>
    onPatch({ activeWindows: next, activeFrom: "", activeTo: "" });
  const banners = section?.banners ?? [];

  const patchBanners = useCallback(
    (next: SduiBanner[]) => onPatch({ banners: next }),
    [onPatch],
  );

  const pickFile = useCallback((index: number, file: File | undefined) => {
    if (!file) return;
    if (!POSTER_IMAGE_TYPES.test(file.type)) {
      const message = `Poster must be a WebP, JPEG or PNG image — ${file.name} is ${file.type || "of unknown type"}.`;
      console.error("[sdui] poster file rejected", { name: file.name, type: file.type, size: file.size });
      toast.error(message);
      return;
    }
    setCropSlide(index);
    setCropSource((previous) => {
      if (previous) URL.revokeObjectURL(previous.url);
      return { file, url: URL.createObjectURL(file) };
    });
    setCropOpen(true);
  }, []);

  const applyCrop = useCallback(
    async (cropped: File) => {
      if (!section) {
        const message = "Pick a section before uploading a poster.";
        console.error("[sdui] poster upload has no section");
        toast.error(message);
        return;
      }
      setUploading(true);
      try {
        const url = await uploadSduiPoster(cropped);
        // Compact first, then clamp, so a slide removed while the cropper was open can never leave a
        // hole in the array — a hole serialises as `null` and renders as "no poster attached".
        const current = (section.banners ?? []).filter((banner): banner is SduiBanner => Boolean(banner));
        const requested = cropSlide ?? 0;
        const index = Math.min(Math.max(requested, 0), current.length);
        const existing = current[index];
        const next = [...current];
        next[index] = {
          id: existing?.id ?? newBannerId(section),
          title: existing?.title ?? section.title ?? "",
          subtitle: existing?.subtitle ?? "",
          accent: existing?.accent ?? section.accent ?? "",
          imageUrl: url,
          route: existing?.route,
          couponCode: existing?.couponCode,
          activeFrom: existing?.activeFrom,
          activeTo: existing?.activeTo,
        };
        onPatch({ banners: next });
        setCropOpen(false);
        toast.success(`Poster uploaded to slide ${index + 1}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Poster upload failed";
        console.error("[sdui] poster upload failed", error);
        toast.error(message);
      } finally {
        setUploading(false);
      }
    },
    [cropSlide, onPatch, section],
  );

  if (!section) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        Select a section on the phone to edit it.
      </div>
    );
  }

  /** The preset the current route matches, or null when it is a custom `faazio://` route. */
  const routePreset = SDUI_ROUTE_PRESETS.find((preset) => preset.value === section.seeAllRoute)?.value;
  const routeError =
    routeDraft && !isValidSduiRoute(routeDraft)
      ? "Must be a faazio:// deep link, for example faazio://mart"
      : "";
  const sectionJson = `${JSON.stringify(section, null, 2)}\n`;

  const mode = modeOf(section);
  const dataDriven = isDataDriven(section);
  const hero = isHero(section);
  const storeRail = isStoreRail(section);
  const adPlane = isAdPlane(section);
  const imageOnly = isImageOnly(section);
  const columns = gridColumns(section);
  const radiusKm = numberPreset(section, "radiusKm", 25);
  const query = leafQuery.trim().toLowerCase();
  const leafOptions = leaves
    .filter((row) => !pickedLeaves.includes(row.id))
    .filter((row) => (query ? `${row.name} ${row.id}`.toLowerCase().includes(query) : true))
    .slice(0, 60);
  const districtFilter = districtQuery.trim().toLowerCase();
  const districtOptions = districts
    .filter((row) =>
      districtFilter ? `${row.name} ${row.code}`.toLowerCase().includes(districtFilter) : true,
    )
    .slice(0, 80);
  const pickedDistricts = section.districtIds ?? [];
  const districtLabel = (code: string) =>
    districts.find((row) => row.code === code)?.name ?? code;

  const toggleDistrict = (code: string) => {
    const next = pickedDistricts.includes(code)
      ? pickedDistricts.filter((id) => id !== code)
      : [...pickedDistricts, code];
    onPatch({ districtIds: next });
  };

  const moveSlide = (index: number, delta: number) => {
    const next = [...banners];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [row] = next.splice(index, 1);
    if (!row) return;
    next.splice(target, 0, row);
    patchBanners(next);
  };

  const removeSlide = (index: number) => {
    const next = banners.filter((_, i) => i !== index);
    if (next.length === 0) {
      // The hero carousel needs at least one slide; keep the empty shell rather than a broken layout.
      patchBanners([]);
      return;
    }
    patchBanners(next);
  };

  const addSlide = () => {
    const created: SduiBanner = {
      id: newBannerId(section),
      title: "",
      subtitle: "",
      accent: section.accent,
      imageUrl: "",
    };
    patchBanners([...banners, created]);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Inspector
        </p>
        <p className="mt-1 truncate text-sm font-medium">
          {kind ? KIND_LABELS[kind] : "Legacy section"}
        </p>
        <p className="truncate font-mono text-xs text-muted-foreground">{section.id}</p>
      </div>

      <ScrollArea className="flex-1">
        <div className="space-y-5 p-4">
          {/* Preset geometry the app actually reads: grid width, and the nearby radius. */}
          {kind === "audienceGrid" || kind === "geoRail" ? (
            <div className="space-y-2 rounded-md border p-3">
              <Label>Preset geometry</Label>
              {kind === "audienceGrid" ? (
                <div
                  className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1"
                  role="group"
                  aria-label="Grid columns"
                >
                  {([2, 3] as const).map((count) => (
                    <button
                      key={count}
                      type="button"
                      aria-pressed={columns === count}
                      className={cn(
                        "rounded px-2 py-1 text-xs font-medium transition",
                        columns === count
                          ? "bg-background shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                      onClick={() =>
                        onPatch({ preset: { ...presetOf(section), columns: count } })
                      }
                    >
                      {count} Columns
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="studio-radius">Radius (km)</Label>
                    <p className="text-xs text-muted-foreground">
                      The rail keeps stores within this distance of the shopper.
                    </p>
                  </div>
                  <Input
                    id="studio-radius"
                    type="number"
                    min={1}
                    max={100}
                    className="w-20"
                    value={radiusKm}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      if (!Number.isFinite(next) || next <= 0) return;
                      onPatch({
                        preset: {
                          ...presetOf(section),
                          radiusKm: Math.min(100, Math.round(next)),
                          liveGeo: true,
                        },
                      });
                    }}
                  />
                </div>
              )}
            </div>
          ) : null}

          {/* Copy — hidden on image-only posters (hero, promo pair), which paint art alone. */}
          {imageOnly ? null : (
            <>
              <div className="space-y-2">
                <Label htmlFor="studio-title">Title (English)</Label>
            <Input
              id="studio-title"
              value={section.title}
              placeholder="Shown above the rail"
              onChange={(event) => onPatch({ title: event.target.value })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="studio-title-ta">Title (Tamil)</Label>
            <Input
              id="studio-title-ta"
              value={section.titleTa ?? ""}
              placeholder="தமிழ் தலைப்பு"
              lang="ta"
              onChange={(event) => onPatch({ titleTa: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              Shown when the shopper&apos;s app locale is Tamil; English is the fallback.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="studio-subtitle">Subtitle</Label>
            <Input
              id="studio-subtitle"
              value={section.subtitle ?? ""}
              placeholder="Optional helper line"
              onChange={(event) => onPatch({ subtitle: event.target.value })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="studio-accent">Accent colour</Label>
            <div className="flex items-center gap-2">
              <Input
                id="studio-accent"
                value={section.accent}
                className="font-mono"
                placeholder="#1627E9"
                onChange={(event) => onPatch({ accent: event.target.value })}
              />
              <div className="flex gap-1">
                {ACCENT_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Use ${swatch}`}
                    className={cn(
                      "h-6 w-6 rounded-full border",
                      section.accent === swatch ? "ring-2 ring-offset-1" : "",
                    )}
                    style={{ backgroundColor: swatch }}
                    onClick={() => onPatch({ accent: swatch })}
                  />
                ))}
              </div>
            </div>
          </div>
            </>
          )}

          {/* Hero carousel — one slide per banner, each with its own art, tap target and schedule. */}
          {hero ? (
            <div className="space-y-3 rounded-md border p-3">
              <div className="flex items-center justify-between">
                <Label>Hero slides (7:2)</Label>
                <span className="text-xs text-muted-foreground">{banners.length} slides</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Each slide is cropped to 1600×457 and uploaded to the CDN. A slide outside its IST
                window is dropped from the feed.
              </p>
              {banners.length === 0 ? (
                <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                  No slides yet — the hero publishes empty and collapses.
                </p>
              ) : null}
              {banners.map((banner, index) => (
                <div key={`${banner.id}-${index}`} className="space-y-2 rounded-md border p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium">
                      Slide {index + 1}
                      {banner.title ? ` · ${banner.title}` : ""}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Move slide ${index + 1} up`}
                        disabled={index === 0}
                        onClick={() => moveSlide(index, -1)}
                      >
                        <ChevronUp className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Move slide ${index + 1} down`}
                        disabled={index === banners.length - 1}
                        onClick={() => moveSlide(index, 1)}
                      >
                        <ChevronDown className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove slide ${index + 1}`}
                        onClick={() => removeSlide(index)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  {banner.imageUrl ? (
                    resolveImage(banner.imageUrl) ? (
                      <Image
                        src={resolveImage(banner.imageUrl) as string}
                        alt={`Slide ${index + 1} poster`}
                        width={1600}
                        height={457}
                        unoptimized
                        className="aspect-[7/2] w-full rounded-md border object-cover"
                      />
                    ) : (
                      <div className="flex aspect-[7/2] items-center justify-center rounded-md border border-dashed px-2 text-center text-xs text-destructive">
                        Poster URL cannot be resolved: {banner.imageUrl}
                      </div>
                    )
                  ) : (
                    <div className="flex aspect-[7/2] items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
                      No poster attached
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCropSlide(index);
                      fileRef.current?.click();
                    }}
                  >
                    <Upload className="mr-2 h-4 w-4" />
                    {banner.imageUrl ? "Replace poster" : "Upload poster"}
                  </Button>
                  <Input
                    value={banner.title}
                    aria-label={`Slide ${index + 1} headline`}
                    placeholder="Headline"
                    onChange={(event) => {
                      const next = [...banners];
                      next[index] = { ...banner, title: event.target.value };
                      patchBanners(next);
                    }}
                  />
                  <Input
                    value={banner.route ?? ""}
                    aria-label={`Slide ${index + 1} deep link`}
                    placeholder="faazio://mart/category/sub_v3_sm_milk"
                    className="font-mono text-xs"
                    onChange={(event) => {
                      const next = [...banners];
                      next[index] = { ...banner, route: event.target.value };
                      patchBanners(next);
                    }}
                  />
                  <Input
                    value={banner.couponCode ?? ""}
                    aria-label={`Slide ${index + 1} coupon code`}
                    placeholder="Coupon code (optional)"
                    className="font-mono text-xs uppercase"
                    onChange={(event) => {
                      const next = [...banners];
                      next[index] = { ...banner, couponCode: event.target.value.toUpperCase() };
                      patchBanners(next);
                    }}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor={`slide-${index}-from`} className="text-xs">
                        Live from (IST)
                      </Label>
                      <Input
                        id={`slide-${index}-from`}
                        type="time"
                        value={clockValue(banner.activeFrom)}
                        onChange={(event) => {
                          const next = [...banners];
                          next[index] = { ...banner, activeFrom: event.target.value };
                          patchBanners(next);
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`slide-${index}-to`} className="text-xs">
                        Live until (IST)
                      </Label>
                      <Input
                        id={`slide-${index}-to`}
                        type="time"
                        value={clockValue(banner.activeTo)}
                        onChange={(event) => {
                          const next = [...banners];
                          next[index] = { ...banner, activeTo: event.target.value };
                          patchBanners(next);
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  pickFile(cropSlide ?? Math.max(banners.length - 1, 0), file);
                  event.target.value = "";
                }}
              />
              <Button type="button" variant="outline" size="sm" onClick={addSlide}>
                <Plus className="mr-2 h-4 w-4" />
                Add slide
              </Button>
            </div>
          ) : null}

          {/* Data-driven widgets only: source, sub-categories, sort, cap, see-all CTA. */}
          {dataDriven ? (
            <>
              <div className="space-y-2">
                <Label>Data source</Label>
                <Select
                  value={mode}
                  onValueChange={(value) => onPatch(withMode(section, value as DataSourceMode))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DATA_SOURCE_MODES.map((entry) => (
                      <SelectItem key={entry.key} value={entry.key}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {DATA_SOURCE_MODES.find((entry) => entry.key === mode)?.hint}
                </p>
              </div>

              {mode === "auto" ? (
                <div className="space-y-2">
                  <Label>Sub-categories</Label>
                  <div className="flex flex-wrap gap-1">
                    {pickedLeaves.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        None picked — falls back to the district&apos;s newest rows.
                      </p>
                    ) : null}
                    {pickedLeaves.map((leafId) => (
                      <span
                        key={leafId}
                        className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs"
                      >
                        {leavesById.get(leafId)?.name ?? leafId}
                        <button
                          type="button"
                          aria-label={`Remove ${leafId}`}
                          onClick={() => onRemoveLeaf(leafId)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="relative">
                    <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      className="pl-8"
                      placeholder="Search sub-categories"
                      value={leafQuery}
                      onChange={(event) => setLeafQuery(event.target.value)}
                    />
                  </div>
                  <div className="max-h-40 overflow-y-auto rounded-md border">
                    {leafOptions.length === 0 ? (
                      <p className="p-2 text-xs text-muted-foreground">No leaves match.</p>
                    ) : null}
                    {leafOptions.map((row) => (
                      <button
                        key={row.id}
                        type="button"
                        className="flex w-full items-center justify-between px-2 py-1 text-left text-xs hover:bg-muted"
                        onClick={() => onAddLeaf(row.id)}
                      >
                        <span className="truncate">{row.name}</span>
                        <Plus className="h-3 w-3 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {mode === "pinned" ? (
                <div className="space-y-2">
                  <Label>
                    {storeRail ? "Pinned stores" : "Pinned products"}
                  </Label>
                  {storeRail ? (
                    <StorePicker
                      options={storeOptions}
                      value={section.storeIds ?? []}
                      onChange={(ids) => onPatch({ storeIds: ids })}
                      ariaLabel="Pinned stores"
                    />
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {section.productIds.length === 0
                          ? "No ids pinned — this section will publish empty and collapse."
                          : `${section.productIds.length} ids pinned, in this order.`}
                      </p>
                      <ProductPicker
                        options={productOptions}
                        value={section.productIds}
                        onChange={(ids) => onPatch({ productIds: ids })}
                        ariaLabel="Pinned products"
                      />
                    </>
                  )}
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="studio-sort">Sort order</Label>
                <Select
                  value={section.sort ?? "newest"}
                  onValueChange={(value) =>
                    onPatch({ sort: value as SduiSection["sort"] })
                  }
                >
                  <SelectTrigger id="studio-sort">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SORT_MODES.map((entry) => (
                      <SelectItem key={entry.key} value={entry.key}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {SORT_MODES.find((entry) => entry.key === (section.sort ?? "newest"))?.hint}
                </p>
              </div>

              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="studio-distance">Max distance (km)</Label>
                    <p className="text-xs text-muted-foreground">
                      Applied server-side from the shopper's location. 0 means unbounded.
                    </p>
                  </div>
                  <Input
                    id="studio-distance"
                    type="number"
                    min={0}
                    max={100}
                    className="w-24"
                    value={section.maxDistanceKm ?? 0}
                    onChange={(event) =>
                      onPatch({
                        maxDistanceKm: Math.max(0, Math.min(100, Number(event.target.value) || 0)),
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="studio-sponsored">Inline sponsored ads</Label>
                    <p className="text-xs text-muted-foreground">
                      Promotes paid sector-rail placements from this rail's own category pool to slots
                      2 and 5.
                    </p>
                  </div>
                  <Switch
                    id="studio-sponsored"
                    checked={section.allowSponsored ?? false}
                    onCheckedChange={(checked) =>
                      onPatch({ allowSponsored: checked, maxAds: checked ? (section.maxAds ?? 1) : 0 })
                    }
                  />
                </div>
                {section.allowSponsored ? (
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="studio-max-ads">Max ad slots</Label>
                    <Select
                      value={String(section.maxAds ?? 1)}
                      onValueChange={(value) => onPatch({ maxAds: Number(value) })}
                    >
                      <SelectTrigger id="studio-max-ads" className="w-24">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">1</SelectItem>
                        <SelectItem value="2">2</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="studio-limit">
                    {storeRail ? "Max stores" : "Max items"}
                  </Label>
                  <p className="text-xs text-muted-foreground">Server caps this rail.</p>
                </div>
                <Input
                  id="studio-limit"
                  type="number"
                  min={1}
                  max={30}
                  className="w-20"
                  value={section.limit ?? 12}
                  onChange={(event) => onPatch({ limit: Number(event.target.value) || 0 })}
                />
              </div>

              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="studio-see-all">Show “View all ›” link</Label>
                    <p className="text-xs text-muted-foreground">
                      Renders at the right of the section title, in the accent colour.
                    </p>
                  </div>
                  <Switch
                    id="studio-see-all"
                    checked={Boolean(section.seeAllLabel)}
                    onCheckedChange={(on) =>
                      onPatch(
                        on
                          ? { seeAllLabel: "View all", seeAllRoute: section.seeAllRoute ?? "" }
                          : { seeAllLabel: "", seeAllRoute: "" },
                      )
                    }
                  />
                </div>
                {section.seeAllLabel ? (
                  <div className="grid grid-cols-1 gap-2">
                    <Input
                      value={section.seeAllLabel}
                      aria-label="See all label"
                      placeholder="View all"
                      maxLength={40}
                      onChange={(event) => onPatch({ seeAllLabel: event.target.value })}
                    />
                    <Select
                      value={section.seeAllCategoryId ?? undefined}
                      onValueChange={(value) => onPatch({ seeAllCategoryId: value })}
                    >
                      <SelectTrigger aria-label="View all target category">
                        <SelectValue placeholder="Choose a category or sub-category" />
                      </SelectTrigger>
                      <SelectContent>
                        {leafOptions.map((row) => (
                          <SelectItem key={row.id} value={row.id}>
                            {row.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={routePreset ?? "custom"}
                      onValueChange={(value) => {
                        if (value === "custom") {
                          setRouteDraft(section.seeAllRoute ?? "");
                          setRouteMode("custom");
                          return;
                        }
                        setRouteMode("preset");
                        setRouteDraft("");
                        onPatch({ seeAllRoute: value });
                      }}
                    >
                      <SelectTrigger aria-label="See all destination">
                        <SelectValue placeholder="Choose a destination" />
                      </SelectTrigger>
                      <SelectContent>
                        {SDUI_ROUTE_PRESETS.map((preset) => (
                          <SelectItem key={preset.value} value={preset.value}>
                            {preset.label} — {preset.value}
                          </SelectItem>
                        ))}
                        <SelectItem value="custom">Custom faazio:// route…</SelectItem>
                      </SelectContent>
                    </Select>
                    {routeMode === "custom" || !routePreset ? (
                      <>
                        <Input
                          value={routeDraft}
                          aria-label="See all route"
                          placeholder="faazio://mart/category/..."
                          className={cn(
                            "font-mono text-xs",
                            routeDraft && routeError ? "border-destructive" : "",
                          )}
                          maxLength={256}
                          onChange={(event) => {
                            const next = event.target.value;
                            setRouteDraft(next);
                            // Only a valid deep link reaches the draft, so an invalid route cannot publish.
                            if (next === "" || isValidSduiRoute(next)) {
                              onPatch({ seeAllRoute: next });
                            }
                          }}
                        />
                        {routeDraft && routeError ? (
                          <p className="text-xs text-destructive">{routeError}</p>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  The app draws this CTA in <code>SectionHeader</code> and opens the route on tap.
                </p>
              </div>
            </>
          ) : null}

          {/* Discover chip grid — each chip carries its own rows. */}
          {kind === "chipGrid" ? (
            <div className="space-y-2">
              <Label>Discover chips</Label>
              {(section.chips ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No chips — the grid publishes with an empty chip rail.
                </p>
              ) : null}
              <div className="space-y-2">
                {(section.chips ?? []).map((chip, index) => (
                  <div key={`${chip.id}-${index}`} className="space-y-1 rounded-md border p-2">
                    <div className="flex items-center gap-1">
                      <Input
                        value={chip.label}
                        aria-label={`Chip ${index + 1} label`}
                        placeholder="Label"
                        onChange={(event) => {
                          const chips = [...(section.chips ?? [])];
                          chips[index] = { ...chip, label: event.target.value };
                          onPatch({ chips });
                        }}
                      />
                      <Input
                        className="w-24 font-mono text-xs"
                        value={chip.accent}
                        aria-label={`Chip ${index + 1} accent`}
                        onChange={(event) => {
                          const chips = [...(section.chips ?? [])];
                          chips[index] = { ...chip, accent: event.target.value };
                          onPatch({ chips });
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove chip ${chip.label}`}
                        onClick={() =>
                          onPatch({
                            chips: (section.chips ?? []).filter((_, i) => i !== index),
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {chip.productIds.length} rows · {chip.id}
                    </p>
                  </div>
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const chips = [...(section.chips ?? [])];
                  let index = chips.length + 1;
                  let id = `chip${index}`;
                  while (chips.some((chip) => chip.id === id)) {
                    index += 1;
                    id = `chip${index}`;
                  }
                  chips.push({ id, label: "New chip", accent: section.accent, productIds: [] });
                  onPatch({ chips });
                }}
              >
                <Plus className="mr-2 h-4 w-4" />
                Add chip
              </Button>
            </div>
          ) : null}

          {/* Sponsored ad planes — placement, cap, and collapse-when-empty. */}
          {adPlane ? (
            <div className="space-y-3 rounded-md border p-3">
              <div className="space-y-2">
                <Label htmlFor="studio-placement">Placement</Label>
                <Select
                  value={String(presetOf(section)["placement"] ?? "HOME_TOP")}
                  onValueChange={(value) =>
                    onPatch({ preset: { ...presetOf(section), placement: value } })
                  }
                >
                  <SelectTrigger id="studio-placement">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {AD_PLACEMENTS.map((entry) => (
                      <SelectItem key={entry.key} value={entry.key}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="studio-ad-limit">
                    Max items
                  </Label>
                  <p className="text-xs text-muted-foreground">Live ads only, in sponsored order.</p>
                </div>
                <Input
                  id="studio-ad-limit"
                  type="number"
                  min={0}
                  max={10}
                  className="w-20"
                  value={section.limit ?? 4}
                  onChange={(event) => onPatch({ limit: Number(event.target.value) || 0 })}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="studio-ad-fold">Auto-collapse when 0 live ads</Label>
                  <p className="text-xs text-muted-foreground">Renders 0px until an ad is live.</p>
                </div>
                <Switch
                  id="studio-ad-fold"
                  checked={section.hideWhenEmpty ?? true}
                  onCheckedChange={(checked) => onPatch({ hideWhenEmpty: checked })}
                />
              </div>
            </div>
          ) : null}

          {/* Scheduling & scoping — every widget kind. */}
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="studio-full-day">Full Day (12:00 AM – 11:59 PM)</Label>
                <p className="text-xs text-muted-foreground">
                  Live all day. Turn it off to sell this section only inside the windows you add.
                </p>
              </div>
              <Switch
                id="studio-full-day"
                checked={windows.length === 0}
                onCheckedChange={(on) =>
                  patchWindows(on ? [] : [{ start: "07:00", end: "10:30" }])
                }
              />
            </div>
            {windows.length > 0 ? (
              <div className="space-y-2">
                {windows.map((window, index) => (
                  <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                    <div className="space-y-1">
                      <Label htmlFor={`studio-window-start-${index}`} className="text-xs">
                        From
                      </Label>
                      <Input
                        id={`studio-window-start-${index}`}
                        type="time"
                        value={clockValue(window.start)}
                        onChange={(event) =>
                          patchWindows(
                            windows.map((row, at) =>
                              at === index ? { ...row, start: event.target.value } : row,
                            ),
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`studio-window-end-${index}`} className="text-xs">
                        To
                      </Label>
                      <Input
                        id={`studio-window-end-${index}`}
                        type="time"
                        value={clockValue(window.end)}
                        onChange={(event) =>
                          patchWindows(
                            windows.map((row, at) =>
                              at === index ? { ...row, end: event.target.value } : row,
                            ),
                          )
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => patchWindows(windows.filter((_, at) => at !== index))}
                    >
                      Remove
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={windows.length >= 8}
                  onClick={() => patchWindows([...windows, { start: "19:00", end: "22:00" }])}
                >
                  Add time window
                </Button>
                <p className="text-xs text-muted-foreground">
                  Live inside any one window, IST. Up to 8 — so breakfast and dinner can share one
                  section.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Always live.</p>
            )}
          </div>

          <details className="group rounded-md border">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2">
              <span className="text-xs font-semibold">District targeting</span>
              {pickedDistricts.length === 0 ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                  All districts
                </span>
              ) : (
                <>
                  {pickedDistricts.slice(0, 3).map((code) => (
                    <span
                      key={code}
                      className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary"
                    >
                      {districtLabel(code)}
                    </span>
                  ))}
                  {pickedDistricts.length > 3 ? (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                      +{pickedDistricts.length - 3}
                    </span>
                  ) : null}
                </>
              )}
              <span className="ml-auto text-[11px] font-medium text-primary group-open:hidden">
                Edit districts
              </span>
              <span className="ml-auto hidden text-[11px] text-muted-foreground group-open:inline">
                Done
              </span>
            </summary>
            <div className="space-y-2 border-t p-3">
              <Input
                placeholder="Search districts"
                value={districtQuery}
                onChange={(event) => setDistrictQuery(event.target.value)}
              />
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-1">
                {districtOptions.length === 0 ? (
                  <p className="p-2 text-xs text-muted-foreground">No districts match.</p>
                ) : null}
                {districtOptions.map((row) => (
                  <label
                    key={row.code}
                    className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted"
                  >
                    <input
                      type="checkbox"
                      className="h-3 w-3"
                      checked={pickedDistricts.includes(row.code)}
                      onChange={() => toggleDistrict(row.code)}
                    />
                    <span className="truncate">{row.name}</span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Empty means every district. A scoped section is hidden while the shopper&apos;s
                district is unresolved.
              </p>
            </div>
          </details>

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label htmlFor="studio-hide">Hide when empty</Label>
              <p className="text-xs text-muted-foreground">
                Collapse to 0px when the district has no rows.
              </p>
            </div>
            <Switch
              id="studio-hide"
              checked={section.hideWhenEmpty ?? dataDriven}
              onCheckedChange={(checked) => onPatch({ hideWhenEmpty: checked })}
            />
          </div>

          {/* Developer escape hatch: the full section JSON, kept collapsed so it never dominates. */}
          <details className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">
              Advanced / Developer JSON
            </summary>
            <div className="mt-2 flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(jsonEditing ? jsonDraft : sectionJson)
                    .then(() => toast.success("Section JSON copied"))
                    .catch(() => toast.error("Could not copy — select the text instead"));
                }}
              >
                <Copy className="mr-1 h-3 w-3" /> Copy JSON
              </Button>
              <Button
                type="button"
                size="sm"
                variant={jsonEditing ? "secondary" : "ghost"}
                onClick={() => {
                  setJsonEditing((current) => !current);
                  setJsonDraft(sectionJson);
                  setJsonIssues([]);
                }}
              >
                {jsonEditing ? "Cancel edit" : "Edit JSON"}
              </Button>
            </div>

            {jsonEditing ? (
              <div className="mt-2 space-y-2">
                <Textarea
                  value={jsonDraft}
                  aria-label="Section JSON"
                  spellCheck={false}
                  className="min-h-[220px] font-mono text-[11px]"
                  onChange={(event) => setJsonDraft(event.target.value)}
                />
                {jsonIssues.length > 0 ? (
                  <ul className="space-y-1 text-[11px] text-destructive">
                    {jsonIssues.map((issue) => (
                      <li key={`${issue.path}-${issue.message}`}>
                        <span className="font-mono">{issue.path}</span>: {issue.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    let parsed: unknown;
                    try {
                      parsed = JSON.parse(jsonDraft);
                    } catch (cause) {
                      setJsonIssues([
                        {
                          path: "$",
                          message: cause instanceof Error ? cause.message : "Invalid JSON",
                        },
                      ]);
                      return;
                    }
                    const check = validateSection(parsed);
                    if (!check.data) {
                      setJsonIssues(check.issues);
                      return;
                    }
                    setJsonIssues([]);
                    setJsonEditing(false);
                    onPatch(check.data as Partial<SduiSection>);
                    toast.success("Section JSON applied to the draft");
                  }}
                >
                  Apply JSON
                </Button>
              </div>
            ) : (
              <pre className="mt-2 max-h-64 overflow-auto font-mono text-[11px]">{sectionJson}</pre>
            )}
          </details>
        </div>
      </ScrollArea>

      <PosterCropper
        open={cropOpen && Boolean(cropSource)}
        source={cropSource}
        busy={uploading}
        onCancel={() => setCropOpen(false)}
        onApply={applyCrop}
      />
      {uploading ? (
        <p className="flex items-center gap-2 border-t px-4 py-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Uploading poster…
        </p>
      ) : null}
    </div>
  );
}
