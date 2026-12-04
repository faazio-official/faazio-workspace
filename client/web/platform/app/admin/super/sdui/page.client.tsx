"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { ProductPicker } from "@/components/patterns/ProductPicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { useLiveProducts, usePortalLoading, useSduiLayouts } from "@/lib/api/hooks";
import { saveSduiLayoutHome } from "@/lib/api";
import type { SduiCampaign, SduiSection } from "@/data/types";

/** Comma/newline separated id list -> trimmed, non-empty ids. */
function parseIds(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function SuperSdui() {
  const loading = usePortalLoading();
  const layouts = useSduiLayouts({ layoutId: "home" });
  const layout = layouts[0];
  const [draft, setDraft] = useState<SduiSection[]>([]);
  const [dirty, setDirty] = useState(false);
  // One authoritative ACTIVE catalog read for every row's picker (never a per-row fetch).
  const { data: catalog } = useLiveProducts({ status: "ACTIVE" });
  const options = useMemo(
    () =>
      catalog.map((p) => ({
        id: p.productId,
        name: p.name,
        sector: p.sector,
      })),
    [catalog],
  );

  useEffect(() => {
    setDraft(layout?.sections ?? []);
    setDirty(false);
  }, [layout]);

  const patch = (id: string, next: Partial<SduiSection>) => {
    setDraft((rows) => rows.map((s) => (s.id === id ? { ...s, ...next } : s)));
    setDirty(true);
  };

  const patchCampaign = (sectionId: string, campaignId: string, next: Partial<SduiCampaign>) => {
    setDraft((rows) =>
      rows.map((s) =>
        s.id === sectionId
          ? {
              ...s,
              campaigns: (s.campaigns ?? []).map((c) =>
                c.id === campaignId ? { ...c, ...next } : c,
              ),
            }
          : s,
      ),
    );
    setDirty(true);
  };

  const publish = () => {
    saveSduiLayoutHome(draft);
    setDirty(false);
    toast.success(`Home layout v${(layout?.version ?? 0) + 1} published`);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="App layout"
        description={`Rails and product picks the customer app reads, in display order. Posters live on Banners.${layout ? ` v${layout.version} · ${formatDateTime(layout.updatedAt)}` : ""}`}
      />

      <SectionCard
        title={`${draft.length} sections`}
        actions={
          <div className="flex items-center gap-1.5">
            <ComponentHelp id="publish-button" label="About publishing the layout" />
            <Button size="sm" onClick={publish} disabled={!dirty}>
              {dirty ? "Publish changes" : "Published"}
            </Button>
          </div>
        }
      >
        <DataShell
          loading={loading}
          isEmpty={draft.length === 0}
          empty={
            <EmptyState
              title="No layout"
              description="The gateway has no Home SDUI layout (or you are offline)."
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-40">Section</TableHead>
                <TableHead className="w-56">
                  <span className="inline-flex items-center gap-1.5">
                    Title
                    <ComponentHelp id="section-title" label="About the section title" />
                  </span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1.5">
                    Products &amp; fill
                    <ComponentHelp id="section-product-ids" label="About pinned products and fill" />
                  </span>
                </TableHead>
                <TableHead className="w-24 text-right">Rows</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {draft.map((s) => (
                <Fragment key={s.id}>
                  <TableRow>
                    <TableCell className="num align-top text-muted-foreground">{s.id}</TableCell>
                    <TableCell className="align-top">
                      <Input
                        value={s.title}
                        onChange={(e) => patch(s.id, { title: e.target.value })}
                        aria-label={`${s.id} title`}
                      />
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="space-y-2">
                        <ProductPicker
                          options={options}
                          value={s.productIds}
                          onChange={(productIds) => patch(s.id, { productIds })}
                          ariaLabel={`${s.id} products`}
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <ToggleGroup
                            type="single"
                            size="sm"
                            value={s.fillMode ?? "pinned_auto"}
                            onValueChange={(v) =>
                              v && patch(s.id, { fillMode: v as SduiSection["fillMode"] })
                            }
                            aria-label={`${s.id} fill mode`}
                          >
                            <ToggleGroupItem value="pinned" className="text-xs">
                              Pinned only
                            </ToggleGroupItem>
                            <ToggleGroupItem value="pinned_auto" className="text-xs">
                              Pinned + auto
                            </ToggleGroupItem>
                            <ToggleGroupItem value="auto" className="text-xs">
                              Auto
                            </ToggleGroupItem>
                          </ToggleGroup>
                          <Input
                            type="number"
                            min={1}
                            max={30}
                            value={s.limit ?? 12}
                            onChange={(e) =>
                              patch(s.id, {
                                limit: Math.min(30, Math.max(1, Number(e.target.value) || 12)),
                              })
                            }
                            aria-label={`${s.id} rail limit`}
                            className="h-8 w-16 text-xs"
                          />
                          <span className="text-xs text-muted-foreground">per rail</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="num align-top text-right text-xs text-muted-foreground">
                      {s.storeIds?.length || s.campaigns?.length || "—"}
                    </TableCell>
                  </TableRow>
                  {s.campaigns?.length ? (
                    <TableRow>
                      <TableCell colSpan={4} className="bg-muted/30">
                        <div className="space-y-2">
                          <div className="flex items-center gap-1.5">
                            <p className="text-xs font-medium text-muted-foreground">
                              {s.id} campaigns
                            </p>
                            <ComponentHelp id="campaign-editor" label="About the campaign editor" />
                          </div>
                          {s.campaigns.map((c) => (
                            <div
                              key={c.id}
                              className="grid grid-cols-1 gap-2 rounded border border-border p-2 md:grid-cols-4"
                            >
                              <div className="num self-center text-xs text-muted-foreground">{c.id}</div>
                              <Input
                                value={c.storeId}
                                onChange={(e) => patchCampaign(s.id, c.id, { storeId: e.target.value })}
                                aria-label={`${c.id} store id`}
                                placeholder="Store id"
                              />
                              <Input
                                type="number"
                                min={1}
                                max={2}
                                value={c.carousel}
                                onChange={(e) =>
                                  patchCampaign(s.id, c.id, {
                                    carousel: Number(e.target.value) === 2 ? 2 : 1,
                                  })
                                }
                                aria-label={`${c.id} carousel`}
                                placeholder="Carousel"
                              />
                              <Textarea
                                value={c.productIds.join(", ")}
                                rows={2}
                                onChange={(e) =>
                                  patchCampaign(s.id, c.id, { productIds: parseIds(e.target.value) })
                                }
                                aria-label={`${c.id} product ids`}
                                placeholder="Product ids"
                              />
                            </div>
                          ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>
    </div>
  );
}

export default SuperSdui;