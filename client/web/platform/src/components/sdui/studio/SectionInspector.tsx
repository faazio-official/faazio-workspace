"use client";

// Right pane of the SDUI Studio: the locked-preset inspector for the section selected on the phone
// canvas. Every control writes to the draft only; the toolbar publishes. Geometry (columns, ratio,
// card width) is displayed read-only because it is the native preset, not an authoring choice.

import { useCallback, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { Loader2, Plus, Search, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import type { SduiSection } from "@/data/types";
import type { CategoryRow } from "@/lib/api";
import { uploadSduiPoster } from "@/lib/api/sduiLayouts";
import {
  DATA_SOURCE_MODES,
  type DataSourceMode,
  geometryLabel,
  kindOf,
  modeOf,
  presetOf,
  withMode,
} from "@/lib/sdui/studio";
import { PosterCropper } from "@/components/sdui/PosterCropper";
import { ProductPicker, type ProductPickerOption } from "@/components/patterns/ProductPicker";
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
import { cn } from "@/lib/utils";

interface Props {
  section: SduiSection | null;
  leaves: CategoryRow[];
  productOptions: ProductPickerOption[];
  onPatch: (patch: Partial<SduiSection>) => void;
  onRemoveLeaf: (leafId: string) => void;
  onAddLeaf: (leafId: string) => void;
}

const ACCENT_SWATCHES = ["#1627E9", "#F25C3D", "#0F766E", "#8B5CF6", "#C2410C", "#111827"];

export function SectionInspector({
  section,
  leaves,
  productOptions,
  onPatch,
  onRemoveLeaf,
  onAddLeaf,
}: Props) {
  const [leafQuery, setLeafQuery] = useState("");
  const [cropOpen, setCropOpen] = useState(false);
  const [cropSource, setCropSource] = useState<{ file: File; url: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const kind = section ? kindOf(section) : null;
  const leavesById = useMemo(() => new Map(leaves.map((row) => [row.id, row])), [leaves]);
  const pickedLeaves = section?.taxonomyCategoryIds ?? [];

  const pickFile = useCallback((file: File | undefined) => {
    if (!file) return;
    setCropSource({ file, url: URL.createObjectURL(file) });
    setCropOpen(true);
  }, []);

  const applyCrop = useCallback(
    async (cropped: File) => {
      setUploading(true);
      try {
        const url = await uploadSduiPoster(cropped);
        const banners = [...(section?.banners ?? [])];
        banners[0] = {
          id: banners[0]?.id ?? `${section?.id ?? "hero"}-poster`,
          title: banners[0]?.title ?? section?.title ?? "",
          subtitle: banners[0]?.subtitle ?? "",
          accent: banners[0]?.accent ?? section?.accent ?? "",
          imageUrl: url,
        };
        onPatch({ banners });
        setCropOpen(false);
        toast.success("Poster uploaded and attached to the hero");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Poster upload failed");
      } finally {
        setUploading(false);
      }
    },
    [onPatch, section],
  );

  if (!section) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        Select a section on the phone to edit it.
      </div>
    );
  }

  const mode = modeOf(section);
  const dynamic = kind === "productRail" || kind === "audienceGrid" || kind === "chipGrid" ||
    kind === "storeRail" || leaves.length > 0;
  const query = leafQuery.trim().toLowerCase();
  const leafOptions = leaves
    .filter((row) => !pickedLeaves.includes(row.id))
    .filter((row) => (query ? `${row.name} ${row.id}`.toLowerCase().includes(query) : true))
    .slice(0, 60);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Inspector
        </p>
        <p className="mt-1 truncate font-mono text-sm">{section.id}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {kind ?? "kind unset"} · {geometryLabel(section)}
        </p>
      </div>

      <ScrollArea className="flex-1">
        <div className="space-y-5 p-4">
          <div className="space-y-2">
            <Label htmlFor="studio-title">Section title</Label>
            <Input
              id="studio-title"
              value={section.title}
              placeholder="Shown above the rail"
              onChange={(event) => onPatch({ title: event.target.value })}
            />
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

          {dynamic ? (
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
                  <Label>Taxonomy sub-categories</Label>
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
                  <Label>Pinned products</Label>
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
                </div>
              ) : null}

              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="studio-limit">Max items</Label>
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

              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="studio-hide">Hide when empty</Label>
                  <p className="text-xs text-muted-foreground">
                    Collapse to 0px when the district has no rows.
                  </p>
                </div>
                <Switch
                  id="studio-hide"
                  checked={section.hideWhenEmpty ?? false}
                  onCheckedChange={(checked) => onPatch({ hideWhenEmpty: checked })}
                />
              </div>
            </>
          ) : null}

          {kind === "heroCarousel" ? (
            <div className="space-y-2">
              <Label>Hero poster (7:2)</Label>
              <p className="text-xs text-muted-foreground">
                Cropped to 1600×457 and uploaded to the CDN; the widget-plane publish attaches it.
              </p>
              {section.banners?.[0]?.imageUrl ? (
                <Image
                  src={section.banners[0].imageUrl}
                  alt="Current hero poster"
                  width={1600}
                  height={457}
                  unoptimized
                  className="aspect-[7/2] w-full rounded-md border object-cover"
                />
              ) : (
                <div className="flex aspect-[7/2] items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
                  No poster attached
                </div>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => pickFile(event.target.files?.[0])}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileRef.current?.click()}
              >
                <Upload className="mr-2 h-4 w-4" />
                Upload poster
              </Button>
            </div>
          ) : null}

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
                  <div key={chip.id} className="flex items-center gap-1">
                    <Input
                      className="w-24"
                      value={chip.id}
                      aria-label={`Chip ${index + 1} id`}
                      onChange={(event) => {
                        const chips = [...(section.chips ?? [])];
                        chips[index] = { ...chip, id: event.target.value };
                        onPatch({ chips });
                      }}
                    />
                    <Input
                      value={chip.label}
                      aria-label={`Chip ${index + 1} label`}
                      onChange={(event) => {
                        const chips = [...(section.chips ?? [])];
                        chips[index] = { ...chip, label: event.target.value };
                        onPatch({ chips });
                      }}
                    />
                    <Input
                      className="w-20 font-mono"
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
                        onPatch({ chips: (section.chips ?? []).filter((row) => row.id !== chip.id) })
                      }
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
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

          <div className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Locked preset</p>
            <pre className="mt-1 overflow-x-auto font-mono text-[11px]">
              {JSON.stringify(presetOf(section), null, 2)}
            </pre>
          </div>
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
