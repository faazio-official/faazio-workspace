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
import { usePortalLoading, useSduiLayouts } from "@/lib/api/hooks";
import { saveSduiLayoutHome } from "@/lib/api";
import { listSduiVersions, publishSduiLayout, signSduiMediaUpload, uploadToR2, type SduiLayoutVersion } from "@/lib/api/sduiLayouts";
import { toWebp } from "@/lib/sdui/webp";
import { posterProblem } from "@/lib/sdui/poster";
import { validateLayout, type SduiLayoutPayload } from "@/lib/sdui/layoutSchema";
import {
  BANNER_SURFACES,
  CTA_PRESETS,
  EMPTY_BANNER_DRAFT,
  bannerIssues,
  draftFromWidget,
  surfaceByKey,
  withBanner,
  withHouseBanner,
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
  const homeLayout = useSduiLayouts({ layoutId: "home" })[0];
  const sections = useMemo(() => homeLayout?.sections ?? [], [homeLayout]);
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
      const problem = await posterProblem(file);
      if (problem) {
        toast.error(problem);
        return;
      }
      const webp = await toWebp(file);
      const ticket = await signSduiMediaUpload({ filename: webp.name, contentType: webp.type, kind: "image" });
      const url = await uploadToR2(ticket, webp, webp.type);
      patch({ imageUrl: url });
      toast.success("Poster uploaded to the CDN");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That image could not be uploaded");
    } finally {
      setUploading(false);
    }
  }, [patch]);

  /**
   * Publishes the banner into the control plane (the compiled widget the app reads from
   * `GET /sdui/layout`) and, for surfaces that have one, mirrors it into the SDUI house fallback
   * shown when no live banner fills the slot. Both writes are real; neither is optimistic.
   */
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
      if (surface.houseSectionId && sections.length > 0) {
        saveSduiLayoutHome(withHouseBanner(sections, surface, draft));
      }
      toast.success(`Banner published as v${row.versionNum}`, {
        description: "The app picks it up on its next layout poll (60 s).",
      });
      setReloadTick((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Publish failed");
    } finally {
      setPublishing(false);
    }
  }, [draft, issues, scope.layout, sections, surface]);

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
      if (surface.houseSectionId && sections.length > 0) {
        saveSduiLayoutHome(withHouseBanner(sections, surface, null));
      }
      toast.success(`Banner removed as v${row.versionNum}`);
      setReloadTick((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the banner");
    } finally {
      setPublishing(false);
    }
  }, [scope.layout, sections, surface]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Banners"
        description="One poster per surface. Sellers no longer run banners — they buy product rails only."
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
              <Label>Poster (16:9)</Label>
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
            </div>

            <div className="space-y-1.5">
              <Label>Headline</Label>
              <Input
                maxLength={60}
                value={draft.headline}
                onChange={(e) => patch({ headline: e.target.value })}
                placeholder="Weekend sale"
              />
              <p className="num text-[11px] text-muted-foreground">{draft.headline.length}/60</p>
            </div>

            <div className="space-y-1.5">
              <Label>Subtitle</Label>
              <Input
                maxLength={120}
                value={draft.subtitle}
                onChange={(e) => patch({ subtitle: e.target.value })}
                placeholder="Up to 40% off"
              />
              <p className="num text-[11px] text-muted-foreground">{draft.subtitle.length}/120</p>
            </div>

            <div className="space-y-1.5">
              <Label>Call to action</Label>
              <div className="flex flex-wrap gap-2">
                {CTA_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => patch({ cta: c })}
                    aria-pressed={draft.cta === c}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-[12px] font-medium ring-1 transition-colors",
                      draft.cta === c
                        ? "bg-primary text-primary-foreground ring-primary"
                        : "bg-secondary text-muted-foreground ring-border",
                    )}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Coupon code (optional)</Label>
              <Input
                maxLength={24}
                value={draft.couponCode}
                onChange={(e) => patch({ couponCode: e.target.value.toUpperCase() })}
                placeholder="SAVE40"
              />
              <p className="text-[11px] text-muted-foreground">
                {draft.couponCode.trim()
                  ? `Tapping the banner opens faazio://food/offers/${draft.couponCode.trim()} — the only deep link the app resolves today.`
                  : "Leave blank for a non-tappable banner. Only the food-offer deep link is resolvable."}
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Starts</Label>
                <Input type="date" value={draft.startsAt} onChange={(e) => patch({ startsAt: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Ends</Label>
                <Input type="date" value={draft.endsAt} onChange={(e) => patch({ endsAt: e.target.value })} />
              </div>
              <p className="text-[11px] text-muted-foreground sm:col-span-2">
                Set both dates for a scheduled banner; the app dims it with “Offer ended” when the window
                closes. Leave both blank to run until replaced.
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
              <div className="relative aspect-video overflow-hidden rounded-lg bg-muted">
                {draft.imageUrl ? (
                  <img src={draft.imageUrl} alt="" className="size-full object-cover" />
                ) : null}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2 pt-6">
                  <p className="text-[13px] font-medium leading-tight text-white">
                    {draft.headline || "Your headline"}
                  </p>
                  {draft.subtitle ? <p className="text-[11px] text-white/80">{draft.subtitle}</p> : null}
                </div>
                {draft.couponCode.trim() ? (
                  <span className="absolute left-2 top-2 rounded border border-dashed border-white/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                    {draft.couponCode.trim()}
                  </span>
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
                  description="The slot renders its editorial fallback, or collapses when there is none."
                />
              }
            >
              {liveWidget ? (
                <div className="space-y-2 text-[12px]">
                  {liveWidget.media?.url ? (
                    <img src={liveWidget.media.url} alt="" className="w-full rounded-md object-cover" />
                  ) : null}
                  <Row label="Headline" value={liveWidget.copy?.headline || "—"} />
                  <Row label="Subtitle" value={liveWidget.copy?.body || "—"} />
                  <Row label="CTA" value={liveWidget.copy?.cta || "—"} />
                  <Row label="Coupon" value={liveWidget.copy?.code || "—"} />
                  <Row label="Target" value={liveWidget.action?.route || "Not tappable"} />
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
