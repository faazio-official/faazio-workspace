"use client";
// Seller edit & resubmit. Loads the listing plus every sibling pack straight from
// `GET /seller/products/{id}` (so a notification deep link lands on a filled form, never a false
// "deleted" flash), shows the admin's feedback note, and saves the whole pack group and the
// resubmission in ONE gateway transaction (`PUT /seller/products/{id}` with `resubmit: true`).
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ImageUploader } from "@/components/patterns/ImageUploader";
import { PackRows, emptyPackRow, type PackRowValue } from "@/components/sellers/PackRows";
import { fetchProductDetail, saveProductDetail, type SellerProductRow } from "@/lib/api";
import { AvailabilitySlotsEditor, type TimeSlot } from "@/components/sellers/AvailabilitySlotsEditor";
import { useCategoryTree, useSellerScope } from "@/lib/api/hooks";
import { packTypeForNetUnit } from "@/lib/productOptions";
import { tamilFieldError } from "@/lib/tamil";
import { cn } from "@/lib/utils";
import { formatDate, parseRupeesToPaisa } from "@/lib/format";
import type { NetUnit, Sector } from "@/data/types";

const RETURNED = new Set<SellerProductRow["status"]>(["CHANGES_REQUESTED", "REJECTED", "DRAFT"]);

/** Review state shown next to the title, so a seller knows where the listing stands at a glance. */
const STATUS_CHIP: Record<SellerProductRow["status"], { label: string; className: string }> = {
  DRAFT: { label: "Draft", className: "bg-muted text-muted-foreground" },
  PENDING_REVIEW: { label: "Under review", className: "bg-info-soft text-info" },
  CHANGES_REQUESTED: { label: "Changes requested", className: "bg-warning-soft text-warning" },
  ACTIVE: { label: "Live", className: "bg-success-soft text-success" },
  REJECTED: { label: "Rejected", className: "bg-warning-soft text-warning" },
  DELISTED: { label: "Delisted", className: "bg-muted text-muted-foreground" },
};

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

export default function EditProduct() {
  const params = useParams<{ id: string }>();
  const productId = params.id;
  const router = useRouter();

  const [product, setProduct] = useState<SellerProductRow | null>(null);
  const [packs, setPacks] = useState<SellerProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const [name, setName] = useState("");
  const [nameTa, setNameTa] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionTa, setDescriptionTa] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [isVeg, setIsVeg] = useState(true);
  const [isPrescription, setIsPrescription] = useState(false);
  const [taxonomyCategoryId, setTaxonomyCategoryId] = useState("");
  const [packRows, setPackRows] = useState<PackRowValue[]>([emptyPackRow()]);
  // Selling windows (0195): loaded from the listing; empty = inherit the store's open/close hours.
  const [slots, setSlots] = useState<TimeSlot[]>([]);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  // Pack row ids stay aligned with the visible rows so an edit updates the existing sibling instead
  // of inserting a duplicate pack.
  const packIds = useRef<(string | undefined)[]>([]);
  const prevRows = useRef<PackRowValue[]>([]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchProductDetail(productId)
      .then(({ product: base, siblings }) => {
        if (cancelled) return;
        const group = siblings.length > 0 ? siblings : [base];
        setProduct(base);
        setPacks(group);
        setName(base.name);
        setNameTa(base.nameTa ?? "");
        setDescription(base.description ?? "");
        setDescriptionTa(base.descriptionTa ?? "");
        setImage(base.imageKey ? `r2:${base.imageKey}` : base.imageUrl || null);
        setIsVeg(base.isVeg !== false);
        setIsPrescription(Boolean(base.isPrescription));
        setTaxonomyCategoryId(base.taxonomyCategoryId ?? "");
        setSlots(base.availabilitySlots ?? []);
        const rows = rowsFrom(group);
        setPackRows(rows);
        packIds.current = group.map((p) => p.id);
        prevRows.current = rows;
        setMissing(false);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [productId]);

  const sector = (product?.app ?? "MART") as Sector;
  const { activeStore } = useSellerScope();
  const tree = useCategoryTree(sector);
  // A listing attaches to a sub-category only (strict two-level taxonomy); a top-level root is a
  // container and a legacy level-3 node is never offered.
  const leaves = useMemo(() => {
    const parents = new Set(tree.map((c) => c.parentId).filter((id): id is string => Boolean(id)));
    return tree.filter((c) => c.parentId !== null && !parents.has(c.id));
  }, [tree]);
  // 0192 — a Mart shop sells only under the root category it registered for. The picker mirrors the
  // gateway rule so a save is never attempted with a leaf the API would refuse with 403.
  const boundCategoryId = sector === "MART" ? activeStore?.sellerCategoryId ?? "" : "";
  const boundCategoryName = activeStore?.sellerCategoryName ?? "";
  const boundLeaves = useMemo(
    () => (boundCategoryId ? leaves.filter((c) => c.parentId === boundCategoryId) : leaves),
    [leaves, boundCategoryId],
  );
  const outsideBound = Boolean(boundCategoryId) && Boolean(taxonomyCategoryId) &&
    !boundLeaves.some((c) => c.id === taxonomyCategoryId);
  const parentName = (id: string | null) =>
    id ? (tree.find((c) => c.id === id)?.name ?? "") : "";
  const selectedLeaf = leaves.find((c) => c.id === taxonomyCategoryId);

  const nameTaError = tamilFieldError(nameTa, 200);
  const descriptionTaError = tamilFieldError(descriptionTa, 4000);
  const returned = product ? RETURNED.has(product.status) : false;

  function changeRows(next: PackRowValue[]) {
    const prev = prevRows.current;
    if (next.length === prev.length) {
      // In-place edit: ids stay where they are.
    } else if (next.length > prev.length) {
      packIds.current = [...packIds.current, undefined];
    } else {
      const at = prev.findIndex((row, i) => JSON.stringify(row) !== JSON.stringify(next[i]));
      packIds.current = packIds.current.filter((_, i) => i !== (at === -1 ? prev.length - 1 : at));
    }
    prevRows.current = next;
    setPackRows(next);
  }

  async function save(resubmit: boolean) {
    if (!product) return;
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
    setSaving(true);
    try {
      const options = packRows.map((row, i) => {
        const pricePaisa = parseRupeesToPaisa(row.price);
        const mrpPaisa = row.sameAsPrice ? pricePaisa : parseRupeesToPaisa(row.mrp);
        const style = packTypeForNetUnit(row.unit || "");
        return {
          ...(packIds.current[i] ? { id: packIds.current[i] } : {}),
          pricePaisa,
          ...(mrpPaisa > pricePaisa ? { mrpPaisa } : {}),
          packType: style || "PIECE",
          netQty: Number(row.qty) || 0,
          netUnit: (row.unit || "piece") as NetUnit,
          variantLabel: row.qty && row.unit ? `${row.qty} ${row.unit}` : "",
          inStock: row.inStock,
        };
      });
      const main = options[0];
      const saved = await saveProductDetail(product.id, {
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
        galleryKeys: product.galleryKeys ?? [],
        ...(main
          ? {
              price: main.pricePaisa,
              packType: main.packType,
              netQty: main.netQty,
              netUnit: main.netUnit,
            }
          : {}),
        options,
        availabilitySlots: slots,
        resubmit,
      });
      if (resubmit) {
        toast.success("Changes saved and resubmitted for review", {
          description: "The reviewer sees your updated packs inside the same request.",
        });
      } else {
        toast.success("Changes saved", { description: `Updated ${saved.name}.` });
      }
      router.push("/seller/products");
    } catch (err) {
      toast.error("Could not save the listing", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <PageHeader title="Edit product" description="Catalog" />
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-32 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      </div>
    );
  }

  if (missing || !product) {
    return (
      <>
        <PageHeader title="Edit product" description="Catalog" />
        <div className="pt-4">
          <EmptyState
            title="This listing could not be loaded"
            description="It may have been removed, or you are signed in as a different shop."
          />
          <Link href="/seller/products" className="block pt-3 text-center text-sm font-semibold text-info">
            Back to products
          </Link>
        </div>
      </>
    );
  }

  const ready =
    name.trim().length >= 3 &&
    packRows.every((r) => parseRupeesToPaisa(r.price) > 0) &&
    !nameTaError &&
    !descriptionTaError;

  return (
    <div className="space-y-4 pb-24">
      <PageHeader
        title="Edit product"
        description={[product.name, `${packs.length} pack${packs.length === 1 ? "" : "s"}`].join(" · ")}
        actions={
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold",
              STATUS_CHIP[product.status].className,
            )}
          >
            {STATUS_CHIP[product.status].label}
          </span>
        }
      />

      {product.reviewReason?.trim() ? (
        <section
          aria-label="Review feedback"
          className="flex gap-3 rounded-xl border border-warning/30 bg-warning-soft p-4"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-bold text-foreground">
              {product.status === "REJECTED" ? "This listing was rejected" : "Changes requested by review"}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
              {product.reviewReason}
            </p>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Fix the points above, then use “Save &amp; resubmit for review”.
            </p>
          </div>
        </section>
      ) : null}

      <SectionCard title="Product details">
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="edit-name">English name</Label>
            <Input id="edit-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-name-ta">Tamil name</Label>
            <Input
              id="edit-name-ta"
              value={nameTa}
              onChange={(e) => setNameTa(e.target.value)}
              placeholder="Fills from the English name when saved blank"
            />
            {nameTaError ? <p className="text-[11px] text-destructive">{nameTaError}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-desc">English description</Label>
            <Textarea
              id="edit-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-desc-ta">Tamil description</Label>
            <Textarea
              id="edit-desc-ta"
              rows={3}
              value={descriptionTa}
              onChange={(e) => setDescriptionTa(e.target.value)}
            />
            {descriptionTaError ? (
              <p className="text-[11px] text-destructive">{descriptionTaError}</p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-category">Category</Label>
            {boundCategoryId ? (
              <div className="rounded-lg border border-brand/30 bg-brand/5 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wide text-brand">Registered Category</p>
                <p className="text-sm font-semibold">{boundCategoryName || "Your Mart category"}</p>
                <p className="text-[11px] text-muted-foreground">
                  To list items in another Mart category, submit a new Sell with us registration.
                </p>
              </div>
            ) : null}
            <select
              id="edit-category"
              value={taxonomyCategoryId}
              onChange={(e) => setTaxonomyCategoryId(e.target.value)}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
            >
              <option value="">{product.category || "Pick an approved category"}</option>
              {boundLeaves.map((c) => (
                <option key={c.id} value={c.id}>
                  {parentName(c.parentId) ? `${parentName(c.parentId)} · ` : ""}
                  {c.name}
                </option>
              ))}
            </select>
            {outsideBound ? (
              <p className="text-[11px] text-destructive">
                This listing is outside {boundCategoryName || "your registered category"} and cannot be saved
                until it moves to one of its sub-categories.
              </p>
            ) : null}
            {selectedLeaf ? (
              <p className="text-[11px] text-muted-foreground">
                {parentName(selectedLeaf.parentId) || "Top level"} · GST{" "}
                {selectedLeaf.gstRatePct ?? product.gstRatePct ?? 5}%
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label>Cover photo (1:1)</Label>
            <ImageUploader image={image} onChange={setImage} />
          </div>
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={isVeg} onCheckedChange={(v) => setIsVeg(v === true)} />
              Vegetarian
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={isPrescription}
                onCheckedChange={(v) => setIsPrescription(v === true)}
              />
              Rx required
            </label>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Packs &amp; price" description="Every pack of this product is reviewed and updated together.">
        <PackRows
          rows={packRows}
          onChange={changeRows}
          unitOptions={(product.allowedUnits as NetUnit[] | undefined) ?? ["piece", "g", "ml"]}
          sizeChips={(product.packSizeSpecs as string[] | undefined) ?? []}
          removable={packRows.length > 1}
          showErrors={showErrors}
        />
      </SectionCard>

      <SectionCard
        title="Selling hours"
        description="Applies when you save changes — updating the timing window never sends the listing back for review."
      >
        <AvailabilitySlotsEditor
          slots={slots}
          onChange={setSlots}
          storeWindow={
            activeStore
              ? { openTime: activeStore.openTime, closeTime: activeStore.closeTime }
              : undefined
          }
          showErrors={showErrors}
        />
      </SectionCard>

      <SectionCard title="Review">
        <dl className="space-y-1.5 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Status</dt>
            <dd className="font-semibold">{product.status.replace(/_/g, " ")}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Submitted</dt>
            <dd className="num">
              {product.submittedAt ? formatDate(product.submittedAt) : "Not submitted yet"}
            </dd>
          </div>
        </dl>
      </SectionCard>

      <div className="sticky bottom-0 flex flex-col gap-2 border-t border-border bg-background/95 py-3 backdrop-blur sm:flex-row">
        <Button
          className="flex-1"
          disabled={saving || !ready}
          onClick={() => void save(returned)}
        >
          {saving ? "Saving…" : returned ? "Save & resubmit for review" : "Save changes"}
        </Button>
        <Button variant="outline" disabled={saving} onClick={() => router.push("/seller/products")}>
          Cancel
        </Button>
      </div>

      <Link
        href="/seller/products/trash"
        className="flex items-center justify-center gap-2 text-xs font-semibold text-muted-foreground"
      >
        <Trash2 className="size-3.5" /> Removed listings move to the trash
      </Link>
      <DataShell loading={false} isEmpty={false} empty={null}>
        <span className="sr-only">{packs.length} packs loaded</span>
      </DataShell>
    </div>
  );
}
