"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { LayoutGrid, Loader2 } from "lucide-react";
import { SectionCard } from "@/components/patterns/SectionCard";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { fetchRailLayout, saveRailLayout, type RailLayout } from "@/lib/api";

/** Tile-size choices, mapped to the columns the app lays out per row. */
const SIZES: { value: RailLayout["tileSize"]; label: string; columns: number }[] = [
  { value: "sm", label: "Small", columns: 5 },
  { value: "md", label: "Medium", columns: 4 },
  { value: "lg", label: "Large", columns: 3 },
];

const ROWS = [1, 2, 3, 4, 5, 6];
const MAX_ITEMS = [6, 8, 10, 12, 16, 20, 24, 30, 40, 60];

/**
 * The Mart home category rail's shape: how many rows stack under the hero, the tile size, how many
 * curated categories show, and whether labels are drawn. Saved per app (`taxonomy.rail_layouts`,
 * 0167) and drawn by the app exactly as previewed here.
 */
export function CategoryRailLayoutCard() {
  const [layout, setLayout] = useState<RailLayout | null>(null);
  const [draft, setDraft] = useState<RailLayout | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await fetchRailLayout("MART");
      setLayout(next);
      setDraft(next);
    } catch {
      toast.error("Could not load the category rail layout.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const next = await saveRailLayout(draft);
      setLayout(next);
      setDraft(next);
      toast.success("Category rail layout saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the rail layout.");
    } finally {
      setSaving(false);
    }
  }

  const dirty =
    layout !== null &&
    draft !== null &&
    (layout.rows !== draft.rows ||
      layout.tileSize !== draft.tileSize ||
      layout.maxItems !== draft.maxItems ||
      layout.showLabels !== draft.showLabels);

  const columns = SIZES.find((s) => s.value === (draft?.tileSize ?? "md"))?.columns ?? 4;

  return (
    <SectionCard title="Mart category rail">
      <div className="space-y-3">
        <p className="text-[12px] text-muted-foreground">
          The stacked image rail under the Mart hero banner. Tiles use each category&apos;s rail
          image (edit a category to upload one); a category without art shows its icon.
        </p>

        {draft ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label>Rows</Label>
                <Select
                  value={String(draft.rows)}
                  onValueChange={(v) => setDraft({ ...draft, rows: Number(v) })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ROWS.map((r) => (
                      <SelectItem key={r} value={String(r)}>
                        {r} row{r === 1 ? "" : "s"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Tile size</Label>
                <Select
                  value={draft.tileSize}
                  onValueChange={(v) =>
                    setDraft({ ...draft, tileSize: v as RailLayout["tileSize"] })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SIZES.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label} · {s.columns} per row
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Categories shown</Label>
                <Select
                  value={String(draft.maxItems)}
                  onValueChange={(v) => setDraft({ ...draft, maxItems: Number(v) })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MAX_ITEMS.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <div>
                <Label>Show labels</Label>
                <p className="text-[11px] text-muted-foreground">
                  Draw the category name under each tile.
                </p>
              </div>
              <Switch
                checked={draft.showLabels}
                onCheckedChange={(checked) => setDraft({ ...draft, showLabels: checked })}
              />
            </div>

            <div className="rounded-lg border border-dashed border-border p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <LayoutGrid className="size-3.5" /> Preview · {columns} per row
              </div>
              <div className="flex flex-wrap gap-2">
                {Array.from({ length: Math.min(draft.rows * columns, draft.maxItems) }).map(
                  (_, i) => (
                    <div
                      key={i}
                      className="size-10 rounded-lg bg-muted"
                      aria-hidden
                    />
                  ),
                )}
              </div>
            </div>

            <div className="flex justify-end">
              <Button size="sm" onClick={save} disabled={!dirty || saving}>
                {saving ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                Save layout
              </Button>
            </div>
          </>
        ) : (
          <p className="text-[12px] text-muted-foreground">Loading…</p>
        )}
      </div>
    </SectionCard>
  );
}
