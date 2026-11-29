"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ImagePlus, Loader2, RotateCcw, Send, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { usePortalLoading } from "@/lib/api/hooks";
import { listSduiVersions, publishSduiLayout, signSduiMediaUpload, uploadToR2, type SduiLayoutVersion } from "@/lib/api/sduiLayouts";
import { preparePoster } from "@/lib/sdui/poster";
import { validateLayout, type SduiLayoutPayload } from "@/lib/sdui/layoutSchema";
import {
  BANNER_SURFACES,
  EMPTY_BANNER_DRAFT,
  bannerIssues,
  draftFromWidget,
  surfaceByKey,
  withBanner,
  withoutBanner,
  type BannerDraft,
  type BannerSurface,
  type BannerSurfaceKey,
} from "@/lib/sdui/banners";

/** One scope's live layout, plus the widget this surface owns in it. */
interface ScopeState {
  layout: SduiLayoutPayload | null;
  versionNum: number | null;
  publishedAt: string | null;
  loading: boolean;
  error: string | null;
}

const EMPTY_SCOPE: ScopeState = { layout: null, versionNum: null, publishedAt: null, loading: true, error: null };

export default function BannersPage() {
  const portalLoading = usePortalLoading();
  const [surfaceKey, setSurfaceKey] = useState<BannerSurfaceKey>("HOME");
  const surface = surfaceByKey(surfaceKey);
  const [scope, setScope] = useState<ScopeState>(EMPTY_SCOPE);
  const [reloadTick, setReloadTick] = useState(0);
  const [draft, setDraft] = useState<BannerDraft>(EMPTY_BANNER_DRAFT);
  const [uploading, setUploading] = useState(false);
  const [publishing, setPublishing] = useState(false);

  // The live compiled widget for this surface — the honest "what ships right now" read.
  useEffect(() => {
    let cancelled = false;
    setScope((s) => ({ ...s, loading: true, error: null }));
    listSduiVersions({ vertical: surface.vertical, screen: surface.screen, districtId: "" })
      .then((versions) => {
        if (cancelled) return;
        const live: SduiLayoutVersion | undefined = versions.find((v) => v.isLive) ?? versions[0];
        setScope({
          layout: live?.payload ? (live.payload as SduiLayoutPayload) : null,
          versionNum: live?.versionNum ?? null,
          publishedAt: live?.publishedAt ?? null,
          loading: false,
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setScope({
          layout: null,
          versionNum: null,
          publishedAt: null,
          loading: false,
          error: err instanceof Error ? err.message : "Could not read the live layout",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [surface.vertical, surface.screen, reloadTick]);

  const liveWidget = useMemo(
    () => scope.layout?.widgets.find((w) => w.widget_id === surface.widgetId) ?? null,
    [scope.layout, surface.widgetId],
  );

  // Seed the form from what is live so editing never starts from a blank slate.
  useEffect(() => {
    setDraft(draftFromWidget(liveWidget) ?? EMPTY_BANNER_DRAFT);
  }, [liveWidget, surfaceKey]);

  const patch = useCallback((next: Partial<BannerDraft>) => {
    setDraft((cur) => ({ ...cur, ...next }));
  }, []);

  const issues = useMemo(() => bannerIssues(draft), [draft]);
  const dirty = useMemo(() => {
    const live = draftFromWidget(liveWidget);
    return JSON.stringify(live ?? EMPTY_BANNER_DRAFT) !== JSON.stringify(draft);
  }, [draft, liveWidget]);

  const pickPoster = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      // Any picture is accepted: it is centre-cropped to the hero's 16:10 frame before upload.
      const poster = await preparePoster(file);
      const ticket = await signSduiMediaUpload({ filename: poster.name, contentType: poster.type, kind: "image" });
      const url = await uploadToR2(ticket, poster, poster.type);
      patch({ imageUrl: url });
      toast.success("Poster uploaded to the CDN");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That image could not be uploaded");
    } finally {
      setUploading(false);
    }
  }, [patch]);

  const publish = useCallback(async () => {
    if (issues.length > 0) {
      toast.error("Fix the highlighted fields before publishing");
      return;
    }
    const next = withBanner(scope.layout, surface, draft);
    const check = validateLayout(next);
    if (!check.data) {
      toast.error(check.issues[0]?.message ?? "This banner is not valid");
      return;
    }
    setPublishing(true);
    try {
      const row = await publishSduiLayout({
        vertical: surface.vertical,
        screen: surface.screen,
        districtId: "",
        payload: check.data,
        note: `${surface.label} banner`,
      });
      toast.success(`Banner published as v${row.versionNum}`, {
        description: "The app picks it up on its next layout poll (60 s).",
      });
      setReloadTick((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Publish failed");
    } finally {
      setPublishing(false);
    }
  }, [draft, issues, scope.layout, surface]);

  const clear = useCallback(async () => {
    if (!scope.layout) return;
    const next = withoutBanner(scope.layout, surface);
    if (!next) {
      toast.error("This is the layout's only widget — a layout cannot be empty. Replace the banner instead.");
      return;
    }
    setPublishing(true);
    try {
      const row = await publishSduiLayout({
        vertical: surface.vertical,
        screen: surface.screen,
        districtId: "",
        payload: next,
        note: `${surface.label} banner removed`,
      });
      toast.success(`Banner removed as v${row.versionNum}`);
      setReloadTick((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the banner");
    } finally {
      setPublishing(false);
    }
  }, [scope.layout, surface]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Banners"
        description="One poster per surface. Upload any picture — it is cropped to the hero frame automatically."
      />

      <div className="no-scrollbar flex gap-2 overflow-x-auto">
        {BANNER_SURFACES.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => setSurfaceKey(s.key)}
            aria-pressed={s.key === surfaceKey}
            className={cn(
              "shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors",
              s.key === surfaceKey
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-card text-muted-foreground hover:border-primary/40",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      <SurfaceSummary surface={surface} scope={scope} hasLive={!!liveWidget} />

      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <SectionCard title="Creative">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Poster</Label>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={uploading}
                  onClick={() => document.getElementById("banner-poster")?.click()}
                >
                  {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
                  Upload poster
                </Button>
                <span className="text-[12px] text-muted-foreground">or paste a hosted URL</span>
              </div>
              <input
                id="banner-poster"
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void pickPoster(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Input
                value={draft.imageUrl}
                onChange={(e) => patch({ imageUrl: e.target.value })}
                placeholder="https://img.faazio.in/hero.webp"
                aria-label="Poster URL"
              />
              <p className="text-[11px] text-muted-foreground">
                Any size or shape is accepted — it is centre-cropped to 16:10 (1600×1000) before upload.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Starts (optional)</Label>
                <Input type="date" value={draft.startsAt} onChange={(e) => patch({ startsAt: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Ends (optional)</Label>
                <Input type="date" value={draft.endsAt} onChange={(e) => patch({ endsAt: e.target.value })} />
              </div>
              <p className="text-[11px] text-muted-foreground sm:col-span-2">
                Leave both blank and the poster stays live until you replace it. Set both for a scheduled
                banner; the app dims it with “Offer ended” when the window closes.
              </p>
            </div>

            {issues.length > 0 ? (
              <ul className="space-y-1 rounded-md bg-warning-soft px-3 py-2 text-[12px] text-warning" aria-live="polite">
                {issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <Button onClick={publish} disabled={publishing || issues.length > 0 || !dirty}>
                {publishing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                {liveWidget ? "Update banner" : "Publish banner"}
              </Button>
              <Button variant="outline" onClick={() => setReloadTick((n) => n + 1)} disabled={publishing}>
                <RotateCcw className="size-4" /> Reload
              </Button>
              {liveWidget ? (
                <Button variant="outline" onClick={clear} disabled={publishing}>
                  <Trash2 className="size-4" /> Remove
                </Button>
              ) : null}
              {!dirty ? <span className="text-[12px] text-muted-foreground">No changes</span> : null}
            </div>
          </div>
        </SectionCard>

        <div className="space-y-4">
          <SectionCard title="Preview">
            <div className="mx-auto w-full max-w-[280px] overflow-hidden rounded-2xl border border-border bg-card p-2">
              <div className="relative aspect-[16/10] overflow-hidden rounded-lg bg-muted">
                {draft.imageUrl ? (
                  <img src={draft.imageUrl} alt="" className="size-full object-cover" />
                ) : null}
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Live now">
            <DataShell
              loading={portalLoading || scope.loading}
              error={scope.error}
              isEmpty={!liveWidget}
              skeletonRows={3}
              empty={
                <EmptyState
                  title="No banner on this surface"
                  description="Publish a poster to fill it; until then the band stays absent."
                />
              }
            >
              {liveWidget ? (
                <div className="space-y-2 text-[12px]">
                  {liveWidget.media?.url ? (
                    <img src={liveWidget.media.url} alt="" className="w-full rounded-md object-cover" />
                  ) : null}
                  <Row
                    label="Window"
                    value={
                      liveWidget.schedule
                        ? `${liveWidget.schedule.starts_at_utc.slice(0, 16).replace("T", " ")}Z → ${liveWidget.schedule.expires_at_utc.slice(0, 16).replace("T", " ")}Z`
                        : "Until replaced"
                    }
                  />
                  <Row label="Version" value={scope.versionNum ? `v${scope.versionNum}` : "—"} />
                  {scope.publishedAt ? (
                    <Row label="Published" value={formatDateTime(scope.publishedAt)} />
                  ) : null}
                </div>
              ) : null}
            </DataShell>
          </SectionCard>
        </div>
      </div>
    </div>
  );
}

function SurfaceSummary({
  surface,
  scope,
  hasLive,
}: {
  surface: BannerSurface;
  scope: ScopeState;
  hasLive: boolean;
}) {
  return (
    <div className="surface flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-[12px]">
      <span className="text-muted-foreground">{surface.where}</span>
      <span className="text-muted-foreground">
        Reaches <span className="font-medium text-foreground">{surface.apps.join(", ")}</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden
          className={cn("size-1.5 rounded-full", hasLive ? "bg-success" : "bg-muted-foreground")}
        />
        {hasLive ? "Banner live" : "Slot empty"}
      </span>
      {scope.error ? <span className="text-warning">{scope.error}</span> : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/60 pb-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right font-medium">{value}</dd>
    </div>
  );
}
