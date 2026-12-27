"use client";
// Super Admin review dialog. Loads one listing plus every sibling pack (`GET /seller/products/{id}`)
// and renders the same editable layout the seller uses (names, descriptions, category, 1:1 photo,
// veg/Rx, pack rows), so a reviewer can correct a typo, add a missing pack or fix a price inline and
// then approve, request changes or reject — all in one decision.
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ImageUploader } from "@/components/patterns/ImageUploader";
import { PackRows, emptyPackRow, type PackRowValue } from "@/components/sellers/PackRows";
import {
  fetchProductDetail,
  fetchProductStats,
  saveProductDetail,
  setAdminProductOverride,
  setProductStatusNow,
  type ProductStats,
  type SellerProductRow,
} from "@/lib/api";
import { useCategoryTree } from "@/lib/api/hooks";
import { packTypeForNetUnit } from "@/lib/productOptions";
import { tamilFieldError } from "@/lib/tamil";
import { formatDate, formatINR, parseRupeesToPaisa } from "@/lib/format";
import type { NetUnit, Sector } from "@/data/types";

const MAX_REASON = 500;

type Decision = "ACTIVE" | "CHANGES_REQUESTED" | "REJECTED" | "DELISTED";

function rowsFrom(packs: SellerProductRow[]): PackRowValue[] {
  return packs.map((p) => ({
    qty: p.netQty ? String(p.netQty) : "",
    unit: (p.netUnit ?? "") as NetUnit | "",
    price: p.price ? String(p.price) : "",
    mrp: p.mrp && p.mrp > 0 ? String(p.mrp) : "",
    sameAsPrice: !p.mrp || p.mrp <= p.price,
    inStock: p.inStock !== false,
  }));
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

export function ProductReviewDialog({
  productId,
  onClose,
  onDecided,
}: {
  productId: string | null;
  onClose: () => void;
  /** Called after a decision is pushed so the board can re-read the server. */
  onDecided: () => void;
}) {
  const [base, setBase] = useState<SellerProductRow | null>(null);
  const [packs, setPacks] = useState<SellerProductRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const [name, setName] = useState("");
  const [nameTa, setNameTa] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionTa, setDescriptionTa] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [isVeg, setIsVeg] = useState(true);
  const [isPrescription, setIsPrescription] = useState(false);
  const [taxonomyCategoryId, setTaxonomyCategoryId] = useState("");
  const [packRows, setPackRows] = useState<PackRowValue[]>([emptyPackRow()]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<Decision | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockReason, setLockReason] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  const [period, setPeriod] = useState<"day" | "week" | "month" | "year">("month");
  const [stats, setStats] = useState<ProductStats | null>(null);

  const packIds = useRef<(string | undefined)[]>([]);
  const prevRows = useRef<PackRowValue[]>([]);

  const tree = useCategoryTree((base?.sector ?? "MART") as Sector);
  // Products attach to a sub-category only (strict two-level taxonomy): a top-level root is a
  // container, never a selectable listing target even while it temporarily has no active child.
  const leaves = useMemo(() => tree.filter((c) => c.parentId !== null), [tree]);
  const parentName = (id: string | null) => (id ? (tree.find((c) => c.id === id)?.name ?? "") : "");
  // Derived from the pick, so the unit chips and pack sizes below re-render with the new leaf.
  const selectedLeaf = useMemo(
    () => leaves.find((c) => c.id === taxonomyCategoryId),
    [leaves, taxonomyCategoryId],
  );

  useEffect(() => {
    if (!productId) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setShowErrors(false);
    setReason("");
    setBase(null);
    fetchProductDetail(productId)
      .then(({ product, siblings }) => {
        if (cancelled) return;
        const group = siblings.length > 0 ? siblings : [product];
        setBase(product);
        setPacks(group);
        setName(product.name);
        setNameTa(product.nameTa ?? "");
        setLocked(product.adminLockedDisabled === true);
        setLockReason(product.adminLockReason ?? "");
        setDescription(product.description ?? "");
        setDescriptionTa(product.descriptionTa ?? "");
        setImage(product.imageKey ? `r2:${product.imageKey}` : product.imageUrl || null);
        setIsVeg(product.isVeg !== false);
        setIsPrescription(Boolean(product.isPrescription));
        setTaxonomyCategoryId(product.taxonomyCategoryId ?? "");
        const rows = rowsFrom(group);
        setPackRows(rows);
        packIds.current = group.map((p) => p.id);
        prevRows.current = rows;
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [productId]);

  useEffect(() => {
    if (!productId) {
      setStats(null);
      return;
    }
    let cancelled = false;
    fetchProductStats(productId, period)
      .then((res) => {
        if (!cancelled) setStats(res);
      })
      .catch(() => {
        if (!cancelled) setStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, [productId, period]);

  function changeRows(next: PackRowValue[]) {
    const prev = prevRows.current;
    if (next.length > prev.length) {
      packIds.current = [...packIds.current, undefined];
    } else if (next.length < prev.length) {
      const at = prev.findIndex((row, i) => JSON.stringify(row) !== JSON.stringify(next[i]));
      packIds.current = packIds.current.filter((_, i) => i !== (at === -1 ? prev.length - 1 : at));
    }
    prevRows.current = next;
    setPackRows(next);
  }

  const nameTaError = tamilFieldError(nameTa, 200);
  const descriptionTaError = tamilFieldError(descriptionTa, 4000);

  async function decide(decision: Decision) {
    if (!base) return;
    if (!name.trim()) {
      setShowErrors(true);
      toast.error("Add the product name");
      return;
    }
    const badPack = packRows.find((r) => !(parseRupeesToPaisa(r.price) > 0));
    if (badPack) {
      setShowErrors(true);
      toast.error("Every pack needs a selling price");
      return;
    }
    if (decision !== "ACTIVE" && reason.trim().length === 0) {
      toast.error("Add a note so the seller knows what to fix");
      return;
    }
    setBusy(decision);
    try {
      const options = packRows.map((row, i) => {
        const pricePaisa = parseRupeesToPaisa(row.price);
        const mrpPaisa = row.sameAsPrice ? pricePaisa : parseRupeesToPaisa(row.mrp);
        return {
          ...(packIds.current[i] ? { id: packIds.current[i] } : {}),
          pricePaisa,
          ...(mrpPaisa > pricePaisa ? { mrpPaisa } : {}),
          packType: packTypeForNetUnit(row.unit || "") || "PIECE",
          netQty: Number(row.qty) || 0,
          netUnit: (row.unit || "piece") as NetUnit,
          variantLabel: row.qty && row.unit ? `${row.qty} ${row.unit}` : "",
          inStock: row.inStock,
        };
      });
      const main = options[0];
      const saved = await saveProductDetail(base.id, {
        name: name.trim(),
        nameTa: nameTa.trim(),
        description: description.trim(),
        descriptionTa: descriptionTa.trim(),
        ...(taxonomyCategoryId ? { taxonomyCategoryId } : {}),
        isVeg,
        isPrescription,
        ...(image === null
          ? { imageKey: "" }
          : image.startsWith("r2:")
            ? { imageKey: image.slice(3) }
            : {}),
        galleryKeys: base.galleryKeys ?? [],
        ...(main
          ? {
              price: main.pricePaisa,
              packType: main.packType,
              netQty: main.netQty,
              netUnit: main.netUnit,
            }
          : {}),
        options,
      });
      // The decision is what notifies the seller, so it is awaited: only a persisted status change
      // may report success, otherwise the seller never hears about the request.
      await setProductStatusNow(
        saved.id,
        decision,
        decision === "ACTIVE" ? undefined : reason.trim(),
      );
      toast.success(
        decision === "ACTIVE"
          ? base.status === "ACTIVE"
            ? "Listing updated"
            : "Listing approved"
          : decision === "CHANGES_REQUESTED"
            ? "Changes requested"
            : decision === "DELISTED"
              ? "Listing delisted"
              : "Listing rejected",
        {
          description:
            decision === "ACTIVE"
              ? "Your edits are saved and the listing is live for shoppers."
              : "The seller sees your note and can fix and resubmit this pack group.",
        },
      );
      onDecided();
      onClose();
    } catch (err) {
      toast.error("Could not save the review", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={productId !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[88dvh] max-w-3xl overflow-y-auto">
        {loading && !base ? (
          <div className="space-y-3 py-6">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />
            ))}
          </div>
        ) : failed || !base ? (
          <>
            <DialogHeader>
              <DialogTitle>Listing unavailable</DialogTitle>
              <DialogDescription>This listing may have been removed.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="min-w-0 truncate">
                Review · {base.name}
                {packs.length > 1 ? ` · ${packs.length} packs` : ""}
              </DialogTitle>
              <DialogDescription>
                {base.shopName ? `${base.shopName} · ` : ""}
                {base.sellerId} · Submitted{" "}
                {formatDate(base.submittedAt ?? base.updatedAt ?? new Date().toISOString())}
              </DialogDescription>
            </DialogHeader>

            {base.reviewReason ? (
              <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                <p className="min-w-0">
                  <b>Previous note:</b> {base.reviewReason}
                </p>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Product name">
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              </Field>
              <Field label="Product name (Tamil)">
                <Input value={nameTa} onChange={(e) => setNameTa(e.target.value)} maxLength={200} />
                {nameTaError ? <p className="text-[11px] text-destructive">{nameTaError}</p> : null}
              </Field>
              <Field label="Description">
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                />
              </Field>
              <Field label="Description (Tamil)">
                <Textarea
                  value={descriptionTa}
                  onChange={(e) => setDescriptionTa(e.target.value)}
                  rows={2}
                />
                {descriptionTaError ? (
                  <p className="text-[11px] text-destructive">{descriptionTaError}</p>
                ) : null}
              </Field>
              <Field label="Category">
                <select
                  value={taxonomyCategoryId}
                  onChange={(e) => setTaxonomyCategoryId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                >
                  <option value="">{base.category || "Pick an approved category"}</option>
                  {leaves.map((c) => (
                    <option key={c.id} value={c.id}>
                      {parentName(c.parentId) ? `${parentName(c.parentId)} · ` : ""}
                      {c.name}
                    </option>
                  ))}
                </select>
                {selectedLeaf ? (
                  <p className="text-[11px] text-muted-foreground">
                    {parentName(selectedLeaf.parentId) || "Top level"} · GST{" "}
                    {selectedLeaf.gstRatePct ?? base.gstRatePct ?? 5}%
                  </p>
                ) : null}
              </Field>
              <Field label="Cover photo (1:1)">
                <ImageUploader image={image} onChange={setImage} />
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex min-h-[44px] items-center gap-2 text-sm sm:min-h-0">
                <Checkbox checked={isVeg} onCheckedChange={(v) => setIsVeg(v === true)} />
                Vegetarian
              </label>
              <label className="flex min-h-[44px] items-center gap-2 text-sm sm:min-h-0">
                <Checkbox
                  checked={isPrescription}
                  onCheckedChange={(v) => setIsPrescription(v === true)}
                />
                Rx required
              </label>
            </div>

            <div>
              <h3 className="mb-1.5 text-[12px] font-semibold text-muted-foreground">
                Packs &amp; price
              </h3>
              <PackRows
                rows={packRows}
                onChange={changeRows}
                // The approved leaf owns the pack vocabulary (0186); an unconfigured leaf offers
                // nothing new rather than a borrowed default. PackRows keeps each row's own unit.
                unitOptions={(selectedLeaf?.allowedUnits as NetUnit[] | undefined) ?? []}
                sizeChips={selectedLeaf?.packSizeSpecs ?? []}
                removable={packRows.length > 1}
                showErrors={showErrors}
              />
            </div>

            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">Seller</span>
                <span className="min-w-0 truncate text-right font-medium">
                  {base.storeName ?? base.shopName ?? base.sellerName ?? base.sellerId}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">Status</span>
                <span className="font-medium">{base.status.replace(/_/g, " ")}</span>
              </div>
              <div className="mt-2 space-y-1 border-t border-border pt-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Packs · selling price vs MRP
                </p>
                {packRows.map((row, i) => {
                  const pricePaisa = parseRupeesToPaisa(row.price);
                  const mrpPaisa = row.sameAsPrice ? pricePaisa : parseRupeesToPaisa(row.mrp);
                  const label =
                    packs[i]?.variantLabel ||
                    (row.qty && row.unit ? `${row.qty} ${row.unit}` : `Pack ${i + 1}`);
                  return (
                    <div key={`${label}-${i}`} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate text-muted-foreground">{label}</span>
                      <span className="num flex shrink-0 items-center gap-2">
                        <span>{formatINR(pricePaisa)}</span>
                        {mrpPaisa > pricePaisa ? (
                          <s className="text-muted-foreground">{formatINR(mrpPaisa)}</s>
                        ) : null}
                        {mrpPaisa > 0 && mrpPaisa <= pricePaisa ? (
                          <span className="text-warning">MRP {formatINR(mrpPaisa)}</span>
                        ) : null}
                        {mrpPaisa <= 0 ? (
                          <span className="text-[11px] text-muted-foreground">no MRP</span>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-lg border border-border px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12.5px] font-medium">Sales &amp; offer usage</p>
                <div className="flex items-center gap-1">
                  {(["day", "week", "month", "year"] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPeriod(p)}
                      className={
                        period === p
                          ? "rounded-md bg-foreground px-2 py-0.5 text-[11px] font-medium text-background"
                          : "rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
                      }
                    >
                      {p === "day" ? "Daily" : p === "week" ? "Weekly" : p === "month" ? "Monthly" : "Yearly"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Sold</p>
                  <p className="num text-[18px] font-medium">{stats?.soldCount ?? 0}</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Revenue</p>
                  <p className="num text-[18px] font-medium">
                    {formatINR(stats?.revenuePaisa ?? 0, { compact: true })}
                  </p>
                </div>
              </div>
              {(stats?.byOffer ?? []).length > 0 ? (
                <ul className="mt-2 space-y-1 border-t border-border pt-2">
                  {stats!.byOffer.map((offer) => (
                    <li key={offer.couponCode} className="flex justify-between text-[11.5px]">
                      <span className="truncate pr-2">{offer.couponCode || "No offer"}</span>
                      <span className="num text-muted-foreground">{offer.sold} sold</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            <div className="rounded-lg border border-border px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[12.5px] font-medium">Super Admin item lock</p>
                  <p className="text-[11px] text-muted-foreground">
                    Disables this listing platform-wide; the seller cannot re-enable it.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={locked ? "destructive" : "outline"}
                  disabled={lockBusy}
                  onClick={() => {
                    const next = !locked;
                    setLockBusy(true);
                    setAdminProductOverride(base.id, next, lockReason)
                      .then(() => {
                        setLocked(next);
                        toast.success(next ? "Item locked" : "Item unlocked");
                      })
                      .catch((err) => toast.error(err instanceof Error ? err.message : "Could not update the lock"))
                      .finally(() => setLockBusy(false));
                  }}
                >
                  {lockBusy ? "Saving…" : locked ? "Unlock item" : "Lock item"}
                </Button>
              </div>
              <Input
                value={lockReason}
                onChange={(e) => setLockReason(e.target.value)}
                placeholder="Lock reason (optional)"
                className="mt-2 h-8 text-[12px]"
              />
              {locked ? (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {lockReason || "Locked by an administrator"}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="review-note">
                Note to the seller (required to request changes, reject or delist)
              </Label>
              <Textarea
                id="review-note"
                value={reason}
                onChange={(e) => setReason(e.target.value.slice(0, MAX_REASON))}
                rows={3}
                placeholder="e.g. The 500 ml pack price is above the MRP shown on the pack."
              />
              <p className="text-right text-[11px] text-muted-foreground">
                {reason.length}/{MAX_REASON}
              </p>
            </div>

            <DialogFooter className="sticky bottom-0 -mx-6 gap-2 border-t border-border bg-background/95 px-6 py-3 backdrop-blur">
              <Button variant="outline" onClick={onClose} disabled={busy !== null}>
                Close
              </Button>
              <Button
                variant="destructive"
                disabled={busy !== null}
                onClick={() => void decide("REJECTED")}
              >
                {busy === "REJECTED" ? "Rejecting…" : "Reject"}
              </Button>
              <Button
                variant="outline"
                disabled={busy !== null}
                onClick={() => void decide("CHANGES_REQUESTED")}
              >
                {busy === "CHANGES_REQUESTED" ? "Sending…" : "Request changes"}
              </Button>
              <Button
                variant="outline"
                disabled={busy !== null}
                onClick={() => void decide("DELISTED")}
              >
                {busy === "DELISTED" ? "Delisting…" : "Delist"}
              </Button>
              <Button disabled={busy !== null} onClick={() => void decide("ACTIVE")}>
                {busy === "ACTIVE"
                  ? "Saving…"
                  : base.status === "ACTIVE"
                    ? "Save changes"
                    : "Save & approve"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
