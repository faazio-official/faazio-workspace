"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { KpiStrip } from "@/components/patterns/KpiCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { FilterChip } from "@/components/patterns/FilterChip";
import { StatusPill } from "@/components/patterns/Pills";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { fetchPrivateDocumentUrl } from "@/lib/api";
import { remoteConfigured } from "@/lib/config";
import {
  activateDeliveryPartner,
  approveDeliveryProfile,
  approveDeliveryVehicleUpgrade,
  blacklistDeliveryPartner,
  getDeliveryApplication,
  getDeliveryRiderLocation,
  listDeliveryApplications,
  listDeliveryRiders,
  rejectDeliveryApplication,
  requestDeliveryChanges,
  resetDeliveryFace,
  unblacklistDeliveryPartner,
  unsuspendDeliveryPartner,
  uploadDeliveryDocumentReplacement,
  suspendDeliveryPartner,
  verifyDeliveryBank,
  verifyDeliveryDocument,
  type DeliveryBoyLocation,
  type DeliveryDetail,
  type DeliveryRider,
  type DeliveryRiderCategory,
  type DeliveryStatus,
} from "@/lib/api/delivery";

/** 0241 review fields the gateway now projects on the rider and its admin detail DTO. */
type FaceReviewFields = {
  faceRegistered?: boolean;
  faceCheckRequired?: boolean;
  faceCheckReason?: string;
  duplicateFaceFlag?: boolean;
  duplicateFaceMatchRiderId?: string;
  pendingVehicleReview?: boolean;
  pendingVehicleType?: string;
  dlNumberMasked?: string;
  rcNumberMasked?: string;
};

type Scope = "SUPER" | "DISTRICT";
type Tab = "APPLICATIONS" | "RIDERS";
type RiderTab = "ALL" | DeliveryRiderCategory;

const RIDER_TABS: { key: RiderTab; label: string }[] = [
  { key: "ALL", label: "All riders" },
  { key: "AVAILABLE", label: "Available" },
  { key: "AT_PICKUP", label: "At pickup" },
  { key: "AT_DELIVERY", label: "At delivery" },
  { key: "BUSY", label: "Busy / at capacity" },
  { key: "OFFLINE", label: "Offline" },
];

const CATEGORY_LABEL: Record<DeliveryRiderCategory, string> = {
  AVAILABLE: "Available",
  AT_PICKUP: "At pickup",
  AT_DELIVERY: "At delivery",
  BUSY: "Busy",
  OFFLINE: "Offline",
};

const categoryOf = (rider: DeliveryRider): DeliveryRiderCategory =>
  rider.currentCategory ?? (rider.isAvailable ? "AVAILABLE" : "OFFLINE");

const APPLICATION_STATUSES: (DeliveryStatus | "ALL")[] = [
  "ALL",
  "PENDING_REVIEW",
  "CHANGES_REQUESTED",
  "VERIFIED",
  "ACTIVE",
  "REJECTED",
];

const vehicleLabel = (v: string) => v.replace(/_/g, " ").toLowerCase();

/**
 * The document grid the review dialog mirrors from the rider's form (0249): Aadhaar and PAN are
 * captured front and back, the licence / RC / insurance are front/back pairs, and the selfie is
 * a single live capture. A slot the rider never submitted is shown as missing rather than hidden.
 */
const REVIEW_DOC_GROUPS: { label: string; docTypes: string[] }[] = [
  { label: "Aadhaar", docTypes: ["AADHAAR", "AADHAAR_BACK"] },
  { label: "PAN", docTypes: ["PAN", "PAN_BACK"] },
  { label: "Driving licence", docTypes: ["DL_FRONT", "DL_BACK"] },
  { label: "RC", docTypes: ["RC_FRONT", "RC_BACK"] },
  { label: "Insurance", docTypes: ["INSURANCE_FRONT", "INSURANCE_BACK"] },
  { label: "Selfie", docTypes: ["SELFIE"] },
];

/** The statuses an admin may send back for changes: anything still under review (0249). */
const RETURNABLE_STATUSES: DeliveryStatus[] = [
  "APPLIED",
  "PENDING_REVIEW",
  "CHANGES_REQUESTED",
  "VERIFIED",
  "REJECTED",
];

/** One labelled value in a review section. */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-36 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium">{value}</dd>
    </div>
  );
}

/** The short side word printed on a tile: AADHAAR_BACK is the Back, AADHAAR the Front. */
function docSide(docType: string): string {
  if (docType.endsWith("_BACK")) return "Back";
  if (docType.endsWith("_FRONT")) return "Front";
  if (docType === "SELFIE") return "Selfie";
  return "Front";
}

export function DeliveryReviewBoard({ scope }: { scope: Scope }) {
  const [tab, setTab] = useState<Tab>("APPLICATIONS");
  const [status, setStatus] = useState<DeliveryStatus | "ALL">("PENDING_REVIEW");
  const [riderTab, setRiderTab] = useState<RiderTab>("ALL");
  const [query, setQuery] = useState("");
  const [applications, setApplications] = useState<DeliveryRider[]>([]);
  const [riders, setRiders] = useState<DeliveryRider[]>([]);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [location, setLocation] = useState<DeliveryBoyLocation | null>(null);
  const [locationRider, setLocationRider] = useState<DeliveryRider | null>(null);
  const [uploadDocType, setUploadDocType] = useState<string | null>(null);
  const replacementInput = useRef<HTMLInputElement>(null);
  /** Slots the admin ticked for a fix-and-resubmit (a document type, or "BANK"). */
  const [flagged, setFlagged] = useState<string[]>([]);
  /** Short-lived presigned URLs for the inline KYC thumbnails, keyed by asset id. */
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  /** The document open in the zoom lightbox. */
  const [preview, setPreview] = useState<{
    label: string;
    assetId?: string | undefined;
    url?: string | undefined;
  } | null>(null);

  const load = useCallback(async () => {
    if (!remoteConfigured()) {
      setApplications([]);
      setRiders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [apps, active] = await Promise.all([
        listDeliveryApplications({ status }),
        listDeliveryRiders({ status: "ACTIVE" }),
      ]);
      setApplications(apps);
      setRiders(active);
    } catch (err) {
      toast.error("Could not load delivery partners", {
        description: err instanceof Error ? err.message : "The gateway rejected the request.",
      });
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => {
    let list = tab === "APPLICATIONS" ? applications : riders;
    if (tab === "RIDERS" && riderTab !== "ALL") {
      list = list.filter((r) => categoryOf(r) === riderTab);
    }
    if (!query.trim()) return list;
    const q = query.trim().toLowerCase();
    return list.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        r.stateCode.toLowerCase() === q ||
        (r.phone ?? "").includes(q),
    );
  }, [applications, query, riderTab, riders, tab]);

  // 0241: approval now requires every document VERIFIED, the payout account VERIFIED and an
  // enrolled 3-pose face anchor. The button stays disabled with the exact reason instead of
  // bouncing off a server 409.
  const review = detail as (DeliveryDetail & FaceReviewFields) | null;
  const docsVerified =
    Boolean(review) && review!.documents.every((doc) => doc.status === "VERIFIED");
  const bankVerified = review?.bankAccount?.status === "VERIFIED";
  const faceEnrolled = review?.faceRegistered === true;
  const approvalBlockers: string[] = [];
  if (!docsVerified) approvalBlockers.push("every document must be VERIFIED");
  if (!bankVerified) approvalBlockers.push("the payout account must be VERIFIED");
  if (!faceEnrolled) approvalBlockers.push("the rider must enrol their face");

  const openDetail = useCallback(async (id: string) => {
    setBusy(true);
    setReason("");
    setFlagged([]);
    setLocation(null);
    setLocationRider(null);
    try {
      setDetail(await getDeliveryApplication(id));
      setDetailOpen(true);
    } catch (err) {
      toast.error("Could not open this application", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }, []);

  // 0249: the alert bell links here with `?riderId=` so clicking it opens that rider's review
  // dialog straight away instead of landing on the board's default filter.
  useEffect(() => {
    if (typeof window === "undefined" || !remoteConfigured()) return;
    const riderId = new URLSearchParams(window.location.search).get("riderId");
    if (riderId) void openDetail(riderId);
  }, [openDetail]);

  // The inline thumbnails: one short-lived presigned GET per asset, best-effort. A document
  // without a preview still renders its status pill, its note and its review controls.
  useEffect(() => {
    if (!detail) return;
    const pending = detail.documents.filter((doc) => doc.assetId && !thumbs[doc.assetId]);
    if (pending.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const doc of pending) {
        if (!doc.assetId) continue;
        try {
          const url = await fetchPrivateDocumentUrl(doc.assetId);
          if (cancelled || !url) continue;
          setThumbs((prev) => ({ ...prev, [doc.assetId as string]: url }));
        } catch {
          // No preview for this slot.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // Thumbs are keyed by asset id, so a new detail only fetches what it has not fetched yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail]);

  const run = useCallback(
    async (label: string, action: () => Promise<DeliveryDetail | void>) => {
      setBusy(true);
      try {
        const next = await action();
        if (next) setDetail(next);
        toast.success(label);
        await load();
      } catch (err) {
        toast.error(`${label} failed`, {
          description: err instanceof Error ? err.message : "The gateway rejected the change.",
        });
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const uploadReplacement = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      const docType = uploadDocType;
      if (!file || !docType || !detail) return;
      setBusy(true);
      try {
        setDetail(await uploadDeliveryDocumentReplacement(detail.riderId, docType, file));
        toast.success("Replacement uploaded — pending review");
        await load();
      } catch (err) {
        toast.error("Replacement upload failed", {
          description: err instanceof Error ? err.message : "The gateway rejected the upload.",
        });
      } finally {
        setBusy(false);
        setUploadDocType(null);
      }
    },
    [detail, load, uploadDocType],
  );

  /** Open a KYC document in the zoom lightbox (never a forced new tab). */
  const openDocument = useCallback(
    (docType: string, assetId?: string, fileKey?: string) => {
      const cached = assetId ? thumbs[assetId] : undefined;
      setPreview({ label: docType.replace(/_/g, " ").toLowerCase(), assetId, url: cached });
      if (cached || !assetId) return;
      void fetchPrivateDocumentUrl(assetId)
        .then((url) => {
          if (!url) return;
          setThumbs((prev) => ({ ...prev, [assetId]: url }));
          setPreview((current) =>
            current?.assetId === assetId ? { ...current, url } : current,
          );
        })
        .catch(() => {
          toast.error("Could not create a private document link", { description: fileKey });
        });
    },
    [thumbs],
  );

  const toggleFlag = useCallback((docType: string) => {
    setFlagged((prev) =>
      prev.includes(docType) ? prev.filter((t) => t !== docType) : [...prev, docType],
    );
  }, []);

  /** Send the application back to the rider: the ticked slots (or every unverified one). */
  const requestChanges = useCallback(async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const next = await requestDeliveryChanges(detail.riderId, reason.trim(), flagged);
      setDetail(next);
      setFlagged([]);
      toast.success("Changes requested", {
        description: flagged.length
          ? `${flagged.length} item${flagged.length === 1 ? "" : "s"} sent back to the rider.`
          : "Every unverified document was sent back to the rider.",
      });
      await load();
    } catch (err) {
      toast.error("Could not request changes", {
        description: err instanceof Error ? err.message : "The gateway rejected the change.",
      });
    } finally {
      setBusy(false);
    }
  }, [detail, flagged, load, reason]);

  const viewLocation = useCallback(async (rider: DeliveryRider) => {
    setLocationRider(rider);
    setLocation(null);
    try {
      const next = await getDeliveryRiderLocation(rider.riderId);
      setLocation(next);
      if (next.source === "none")
        toast.info("No recent location", { description: "The rider has not sent a heartbeat." });
    } catch (err) {
      toast.error("Could not read the live location", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }, []);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Riders"
        description={
          scope === "SUPER"
            ? "Rider KYC, activation and live availability."
            : "Review rider KYC and live availability."
        }
      />

      <KpiStrip
        items={[
          { label: "Shown", value: String(rows.length) },
          { label: "Applications in view", value: String(applications.length) },
          { label: "Active riders", value: String(riders.length) },
          {
            label: "Available now",
            value: String(riders.filter((r) => categoryOf(r) === "AVAILABLE").length),
          },
        ]}
      />

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <FilterChip
            label="Applications"
            active={tab === "APPLICATIONS"}
            onClick={() => setTab("APPLICATIONS")}
          />
          <FilterChip
            label="Active riders"
            active={tab === "RIDERS"}
            onClick={() => setTab("RIDERS")}
          />
          <div className="mx-1 h-5 w-px bg-border" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, phone or state"
            className="h-[36px] w-56"
          />
          {tab === "APPLICATIONS"
            ? APPLICATION_STATUSES.map((option) => (
                <FilterChip
                  key={option}
                  label={option === "ALL" ? "All" : option.replace(/_/g, " ")}
                  active={status === option}
                  onClick={() => setStatus(option)}
                />
              ))
            : RIDER_TABS.map((option) => (
                <FilterChip
                  key={option.key}
                  label={option.label}
                  active={riderTab === option.key}
                  onClick={() => setRiderTab(option.key)}
                />
              ))}
        </div>

        <DataShell
          loading={loading}
          isEmpty={rows.length === 0}
          empty={
            <EmptyState
              title={tab === "APPLICATIONS" ? "No applications match" : "No active riders"}
              description={
                remoteConfigured()
                  ? "Clear the filters, or wait for a new application to arrive."
                  : "Delivery data isn't connected yet."
              }
            />
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rider</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Vehicle</TableHead>
                <TableHead className="text-right">Capacity</TableHead>
                {tab === "RIDERS" ? <TableHead className="text-right">Load</TableHead> : null}
                {tab === "RIDERS" ? <TableHead>Current state</TableHead> : null}
                <TableHead>Applied</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((rider) => (
                <TableRow key={rider.riderId} className="h-12">
                  <TableCell className="text-[13px] font-medium">
                    <button
                      className="text-primary hover:underline"
                      onClick={() => void openDetail(rider.riderId)}
                    >
                      {rider.fullName || rider.riderId}
                    </button>
                    <p className="text-[11px] text-muted-foreground">
                      {rider.hubZone || rider.city}
                    </p>
                  </TableCell>
                  <TableCell className="num text-[12px]">{rider.phone ?? "—"}</TableCell>
                  <TableCell className="num text-[13px] font-semibold">{rider.stateCode}</TableCell>
                  <TableCell className="text-[12px] capitalize">
                    {vehicleLabel(rider.vehicleType)}
                  </TableCell>
                  <TableCell className="num text-right">{rider.maxCapacity}</TableCell>
                  {tab === "RIDERS" ? (
                    <TableCell className="num text-right">
                      {rider.currentLoad}/{rider.maxCapacity}
                    </TableCell>
                  ) : null}
                  {tab === "RIDERS" ? (
                    <TableCell className="text-[12px]">
                      <span className="rounded-full border border-border px-2 py-0.5 font-medium">
                        {CATEGORY_LABEL[categoryOf(rider)]}
                      </span>
                    </TableCell>
                  ) : null}
                  <TableCell className="num text-[12px]">{formatDate(rider.createdAt)}</TableCell>
                  <TableCell>
                    <StatusPill status={rider.status} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void openDetail(rider.riderId)}
                      >
                        Review
                      </Button>
                      {tab === "RIDERS" ? (
                        <Button size="sm" variant="outline" onClick={() => void viewLocation(rider)}>
                          View location
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataShell>
      </SectionCard>

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{detail?.fullName || "Application"}</DialogTitle>
            <DialogDescription>
              {detail
                ? `${detail.phone ?? ""} · ${detail.city}, ${detail.stateCode} · ${vehicleLabel(detail.vehicleType)} · capacity ${detail.maxCapacity}`
                : ""}
            </DialogDescription>
          </DialogHeader>

          {detail ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill status={detail.status} />
                <span className="text-[12px] text-muted-foreground">
                  District: {detail.districtCode || "—"}
                </span>
              </div>

              {/* 1 — Personal & location: the same first card the rider filled in. */}
              <section className="rounded-lg border border-border p-3">
                <p className="mb-2 text-[12px] font-semibold">Personal &amp; location</p>
                <dl className="grid gap-x-4 gap-y-1 text-[12px] sm:grid-cols-2">
                  <Row label="Phone" value={detail.phone || "—"} />
                  <Row label="Email" value={detail.email || "—"} />
                  <Row label="Emergency contact" value={detail.emergencyContact || "—"} />
                  <Row label="Hub zone" value={detail.hubZone || "—"} />
                  <Row label="Address" value={detail.address || "—"} />
                  <Row label="City" value={detail.city || "—"} />
                  <Row label="Pincode" value={detail.pincode || "—"} />
                  <Row label="District" value={detail.districtCode || "—"} />
                </dl>
              </section>

              {/* 2 — Vehicle & capacity, with the face KYC the rider enrolled against it. */}
              <section className="rounded-lg border border-border p-3">
                <p className="mb-2 text-[12px] font-semibold">Vehicle &amp; capacity</p>
                <dl className="grid gap-x-4 gap-y-1 text-[12px] sm:grid-cols-2">
                  <Row label="Vehicle" value={vehicleLabel(detail.vehicleType)} />
                  <Row label="Orders at once" value={String(detail.maxCapacity)} />
                  <Row label="Driving licence" value={review?.dlNumberMasked || "—"} />
                  <Row label="RC" value={review?.rcNumberMasked || "—"} />
                  <Row
                    label="Face"
                    value={faceEnrolled ? "Enrolled (3 poses)" : "Not enrolled"}
                  />
                </dl>
                {review ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                    <StatusPill status={faceEnrolled ? "VERIFIED" : "PENDING"} />
                    {review.duplicateFaceFlag ? (
                      <span className="rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600">
                        Duplicate face match
                      </span>
                    ) : null}
                    {review.duplicateFaceMatchRiderId && scope === "SUPER" ? (
                      <button
                        className="text-[11px] font-medium text-primary hover:underline"
                        onClick={() => void openDetail(review.duplicateFaceMatchRiderId as string)}
                      >
                        Matched rider: {review.duplicateFaceMatchRiderId}
                      </button>
                    ) : null}
                    {review.pendingVehicleReview ? (
                      <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-medium">
                        Pending vehicle upgrade: {review.pendingVehicleType}
                      </span>
                    ) : null}
                    {review.faceCheckRequired ? (
                      <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                        Face check due{review.faceCheckReason ? ` · ${review.faceCheckReason}` : ""}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {approvalBlockers.length > 0 && detail.status === "PENDING_REVIEW" ? (
                  <p className="mt-2 text-[12px] text-amber-600">
                    Approval blocked: {approvalBlockers.join("; ")}.
                  </p>
                ) : null}
              </section>

              {/* 3 — Documents: the rider's own front / back grid, as inline thumbnails. */}
              <section className="rounded-lg border border-border p-3">
                <p className="mb-3 text-[12px] font-semibold">Documents</p>

                {REVIEW_DOC_GROUPS.map((group) => (
                  <div key={group.label} className="mb-3">
                    <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                      {group.label}
                    </p>
                    <div
                      className={
                        group.docTypes.length > 1
                          ? "grid grid-cols-2 gap-2"
                          : "grid grid-cols-1 gap-2"
                      }
                    >
                      {group.docTypes.map((docType) => {
                        const doc = detail.documents.find((d) => d.docType === docType);
                        const url = doc?.assetId ? thumbs[doc.assetId] : undefined;
                        const marked = flagged.includes(docType);
                        return (
                          <div
                            key={docType}
                            className={`rounded-lg border p-2 ${
                              marked
                                ? "border-amber-500 bg-amber-500/10"
                                : "border-border bg-muted/20"
                            }`}
                          >
                            <button
                              type="button"
                              disabled={!doc}
                              className="block w-full overflow-hidden rounded bg-muted/40"
                              title={doc ? "Open the document" : "The rider has not submitted this"}
                              onClick={() =>
                                doc ? openDocument(docType, doc.assetId, doc.fileKey) : undefined
                              }
                            >
                              {url ? (
                                <img
                                  src={url}
                                  alt={docType.replace(/_/g, " ").toLowerCase()}
                                  className="h-24 w-full object-cover"
                                />
                              ) : (
                                <span className="flex h-24 items-center justify-center text-[11px] text-muted-foreground">
                                  {doc ? "Loading preview…" : "Not submitted"}
                                </span>
                              )}
                            </button>
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[12px] font-medium">{docSide(docType)}</span>
                              {doc ? (
                                <StatusPill status={doc.status} />
                              ) : (
                                <span className="text-[11px] text-destructive">Missing</span>
                              )}
                            </div>
                            {doc?.rejectionReason ? (
                              <p className="mt-1 text-[11px] text-destructive">
                                {doc.rejectionReason}
                              </p>
                            ) : null}
                            {doc ? (
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                {doc.status !== "VERIFIED" ? (
                                  <Button
                                    size="sm"
                                    disabled={busy}
                                    onClick={() =>
                                      void run(`${doc.docType} verified`, () =>
                                        verifyDeliveryDocument(detail.riderId, doc.docType),
                                      )
                                    }
                                  >
                                    Verify
                                  </Button>
                                ) : null}
                                {doc.status !== "VERIFIED" ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() => {
                                      setUploadDocType(doc.docType);
                                      replacementInput.current?.click();
                                    }}
                                  >
                                    Replace
                                  </Button>
                                ) : null}
                                <Button
                                  size="sm"
                                  variant={marked ? "default" : "outline"}
                                  disabled={busy}
                                  onClick={() => toggleFlag(docType)}
                                >
                                  {marked ? "Flagged" : "Flag for re-upload"}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <ComponentHelp
                  helpKey="pattern:delivery-doc-verify"
                  label="About verifying a document"
                />
                <input
                  ref={replacementInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  className="hidden"
                  onChange={(event) => void uploadReplacement(event)}
                />
              </section>

              {/* 4 — Bank account: the payout account the rider entered, masked to its tail. */}
              <section className="rounded-lg border border-border p-3 text-[12px]">
                <p className="mb-2 font-semibold">Bank account</p>
                {detail.bankAccount ? (
                  <>
                    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      <Row label="Account holder" value={detail.bankAccount.accountName} />
                      <Row label="Account number" value={detail.bankAccount.accountNumberMasked} />
                      <Row label="IFSC" value={detail.bankAccount.ifsc} />
                    </dl>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <StatusPill status={detail.bankAccount.status} />
                      {detail.bankAccount.rejectionReason ? (
                        <span className="text-[11px] text-destructive">
                          {detail.bankAccount.rejectionReason}
                        </span>
                      ) : null}
                      {detail.bankAccount.status !== "VERIFIED" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void run("Payout account verified", () =>
                              verifyDeliveryBank(detail.riderId),
                            )
                          }
                        >
                          Verify bank
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant={flagged.includes("BANK") ? "default" : "outline"}
                        disabled={busy}
                        onClick={() => toggleFlag("BANK")}
                      >
                        {flagged.includes("BANK") ? "Flagged" : "Flag for re-upload"}
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="text-muted-foreground">No payout account on file.</p>
                )}
              </section>

              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason (required to request changes, reject or suspend)"
              />

              <div className="flex flex-wrap gap-2">
                {detail.status === "PENDING_REVIEW" ? (
                  <Button
                    disabled={busy || approvalBlockers.length > 0}
                    title={
                      approvalBlockers.length > 0
                        ? `Blocked: ${approvalBlockers.join("; ")}`
                        : undefined
                    }
                    onClick={() =>
                      void run("Profile approved", () => approveDeliveryProfile(detail.riderId))
                    }
                  >
                    Approve profile
                  </Button>
                ) : null}
                <ComponentHelp
                  helpKey="pattern:delivery-profile-approve"
                  label="About approving a rider profile"
                />
                {/* 0249: send the application back for a fix-and-resubmit instead of rejecting it.
                    The ticked slots (or every unverified document when none is ticked) go back to
                    the rider with the reason, and the rider resubmits from a prefilled form. */}
                {RETURNABLE_STATUSES.includes(detail.status) ? (
                  <Button
                    variant="outline"
                    disabled={busy || reason.trim().length < 4}
                    title={
                      reason.trim().length < 4
                        ? "Type a short reason first"
                        : flagged.length > 0
                          ? `Send back: ${flagged.join(", ")}`
                          : "Send back every document that is not verified yet"
                    }
                    onClick={() => void requestChanges()}
                  >
                    Request changes
                  </Button>
                ) : null}
                {detail.status === "PENDING_REVIEW" ||
                detail.status === "CHANGES_REQUESTED" ||
                detail.status === "VERIFIED" ? (
                  <Button
                    variant="destructive"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() =>
                      void run("Application rejected", () =>
                        rejectDeliveryApplication(detail.riderId, reason.trim()),
                      )
                    }
                  >
                    Reject
                  </Button>
                ) : null}
                {scope === "SUPER" && detail.status === "VERIFIED" ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run("Rider activated", () => activateDeliveryPartner(detail.riderId))
                    }
                  >
                    Activate
                  </Button>
                ) : null}
                <ComponentHelp helpKey="pattern:delivery-activate" label="About activating a rider" />
                {detail.status === "ACTIVE" || detail.status === "SUSPENDED" ? (
                  <Button
                    variant="outline"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() =>
                      void run("Rider suspended", () =>
                        suspendDeliveryPartner(detail.riderId, reason.trim()),
                      )
                    }
                  >
                    Suspend
                  </Button>
                ) : null}
                <ComponentHelp helpKey="pattern:delivery-suspend" label="About suspending a rider" />
                {scope === "SUPER" && detail.status !== "BLACKLISTED" ? (
                  <Button
                    variant="destructive"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() =>
                      void run("Rider blacklisted", () =>
                        blacklistDeliveryPartner(detail.riderId, reason.trim()),
                      )
                    }
                  >
                    Blacklist
                  </Button>
                ) : null}
                {/* 0241 reversible lifecycle — every action requires a reason and writes an
                    audit row; Reset Face and Un-blacklist are Super Admin only. */}
                {scope === "SUPER" ? (
                  <Button
                    variant="outline"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() =>
                      void run("Face reset", () =>
                        resetDeliveryFace(detail.riderId, reason.trim()),
                      )
                    }
                  >
                    Reset Face
                  </Button>
                ) : null}
                {detail.status === "SUSPENDED" ? (
                  <Button
                    variant="outline"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() =>
                      void run("Rider un-suspended", () =>
                        unsuspendDeliveryPartner(detail.riderId, reason.trim()),
                      )
                    }
                  >
                    Un-suspend
                  </Button>
                ) : null}
                {scope === "SUPER" && detail.status === "BLACKLISTED" ? (
                  <Button
                    variant="outline"
                    disabled={busy || reason.trim().length < 4}
                    onClick={() =>
                      void run("Rider un-blacklisted", () =>
                        unblacklistDeliveryPartner(detail.riderId, reason.trim()),
                      )
                    }
                  >
                    Un-blacklist
                  </Button>
                ) : null}
                {review?.pendingVehicleReview ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run("Vehicle upgrade approved", () =>
                        approveDeliveryVehicleUpgrade(detail.riderId),
                      )
                    }
                  >
                    Approve {review.pendingVehicleType ?? "vehicle"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={locationRider !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLocationRider(null);
            setLocation(null);
          }
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{locationRider?.fullName || "Rider location"}</DialogTitle>
            <DialogDescription>
              One-time Valkey read; no polling or continuous streaming.
            </DialogDescription>
          </DialogHeader>
          {location?.source === "none" || !location ? (
            <p className="text-[13px] text-muted-foreground">
              {location ? "No recent heartbeat for this rider." : "Reading the latest location…"}
            </p>
          ) : (
            <div className="space-y-3">
              <p className="num text-[12px] text-muted-foreground">
                {location.latitude?.toFixed(5)}, {location.longitude?.toFixed(5)} ·{" "}
                {location.updatedAt ? formatDate(location.updatedAt) : "unknown time"} ·{" "}
                {location.source}
              </p>
              {typeof location.latitude === "number" && typeof location.longitude === "number" ? (
                <iframe
                  title="Rider location map"
                  className="h-64 w-full rounded-lg border border-border"
                  src={`https://www.openstreetmap.org/export/embed.html?bbox=${
                    location.longitude - 0.01
                  },${location.latitude - 0.01},${location.longitude + 0.01},${
                    location.latitude + 0.01
                  }&layer=mapnik&marker=${location.latitude},${location.longitude}`}
                />
              ) : null}
              {typeof location.latitude === "number" && typeof location.longitude === "number" ? (
                <a
                  className="text-[12px] font-medium text-primary hover:underline"
                  href={`https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=16/${location.latitude}/${location.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open larger map
                </a>
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* The KYC document lightbox: a clean zoom of the presigned private image, never a new tab. */}
      <Dialog open={preview !== null} onOpenChange={(open) => (open ? null : setPreview(null))}>
        <DialogContent className="max-h-[92vh] max-w-3xl">
          <DialogHeader>
            <DialogTitle className="capitalize">{preview?.label ?? "Document"}</DialogTitle>
            <DialogDescription>{detail?.fullName || "Rider document"}</DialogDescription>
          </DialogHeader>
          {preview?.url ? (
            <img
              src={preview.url}
              alt={preview.label ?? "Document"}
              className="max-h-[70vh] w-full rounded-lg border border-border object-contain"
            />
          ) : (
            <p className="text-[13px] text-muted-foreground">
              {preview?.assetId ? "Loading the private image…" : "This document has no image."}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
