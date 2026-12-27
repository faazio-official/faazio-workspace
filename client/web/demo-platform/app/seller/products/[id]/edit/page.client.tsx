"use client";
// Seller edit & resubmit. Loads the listing plus every sibling pack straight from
// `GET /seller/products/{id}` (so a notification deep link lands on a filled form, never a false
// "deleted" flash), shows the admin's feedback note, and saves the whole pack group and the
// resubmission in ONE gateway transaction (`PUT /seller/products/{id}` with `resubmit: true`).
// Layout is the shared seller frame: the action bar floats above the bottom navbar, never under it.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronRight, Trash2 } from "lucide-react";
import {
  Card,
  EmptyState,
  PrimaryButton,
  TextField,
  Toggle,
} from "@/components/sellers/kit";
import { CategoryPicker } from "@/components/sellers/CategoryPicker";
import { AutoTransliterateFields } from "@/components/sellers/AutoTransliterateFields";
import {
  DescriptionTranslationFields,
  type TranslatedDescriptions,
} from "@/components/sellers/DescriptionTranslationFields";
import { SellerPageFrame } from "@/components/sellers/frame";
import { ImageUploader } from "@/components/patterns/ImageUploader";
import { resolveImage } from "@/lib/media/productImages";
import { PackRows, emptyPackRow, type PackRowValue } from "@/components/sellers/PackRows";
import { fetchProductDetail, saveProductDetail, type SellerProductRow } from "@/lib/api";
import { AvailabilitySlotsEditor, type TimeSlot } from "@/components/sellers/AvailabilitySlotsEditor";
import { useCategoryTree, useSellerScope } from "@/lib/api/hooks";
import { useSellerMutation } from "@/lib/api/useSellerMutation";
import { packTypeForNetUnit } from "@/lib/productOptions";
import { tamilFieldError } from "@/lib/tamil";
import {
  LOCALIZED_LANGUAGES,
  localizedFieldError,
  localizedTranslations,
} from "@/lib/translationFields";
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

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="px-1">
        <h2 className="text-sm font-bold">{title}</h2>
        {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
      </div>
      <Card>{children}</Card>
    </section>
  );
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
  const [nameKn, setNameKn] = useState("");
  const [nameHi, setNameHi] = useState("");
  const [nameMl, setNameMl] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionTa, setDescriptionTa] = useState("");
  const [descriptionKn, setDescriptionKn] = useState("");
  const [descriptionHi, setDescriptionHi] = useState("");
  const [descriptionMl, setDescriptionMl] = useState("");
  // The saved copy in each translated language: loaded from the listing's `translations` map so an
  // edit never overwrites an authored Kannada/Hindi/Malayalam spelling it could not show.
  const descriptions = useMemo<TranslatedDescriptions>(
    () => ({ ta: descriptionTa, kn: descriptionKn, hi: descriptionHi, ml: descriptionMl }),
    [descriptionTa, descriptionKn, descriptionHi, descriptionMl],
  );
  const [image, setImage] = useState<string | null>(null);
  const [isVeg, setIsVeg] = useState(true);
  const [isPrescription, setIsPrescription] = useState(false);
  const [drugSchedule, setDrugSchedule] = useState("OTC");
  const [hsnCode, setHsnCode] = useState("");
  const [taxonomyCategoryId, setTaxonomyCategoryId] = useState("");
  const [taxPicker, setTaxPicker] = useState(false);
  const [packRows, setPackRows] = useState<PackRowValue[]>([emptyPackRow()]);
  // Selling windows (0195): loaded from the listing; empty = inherit the store's open/close hours.
  const [slots, setSlots] = useState<TimeSlot[]>([]);
  // Timing-only (0224): when on, only `slots` decide availability — the store window is ignored.
  const [timingOnly, setTimingOnly] = useState(false);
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
        setNameTa(base.nameTa ?? base.translations?.ta?.name ?? "");
        setNameKn(base.translations?.kn?.name ?? "");
        setNameHi(base.translations?.hi?.name ?? "");
        setNameMl(base.translations?.ml?.name ?? "");
        setDescription(base.description ?? "");
        setDescriptionTa(base.descriptionTa ?? base.translations?.ta?.desc ?? "");
        setDescriptionKn(base.translations?.kn?.desc ?? "");
        setDescriptionHi(base.translations?.hi?.desc ?? "");
        setDescriptionMl(base.translations?.ml?.desc ?? "");
        setImage(resolveImage(base.imageKey ? `r2:${base.imageKey}` : base.imageUrl));
        setIsVeg(base.isVeg !== false);
        setIsPrescription(Boolean(base.isPrescription));
        setDrugSchedule(base.drugSchedule ?? "OTC");
        setHsnCode(base.hsnCode ?? "");
        setTaxonomyCategoryId(base.taxonomyCategoryId ?? "");
        setSlots(base.availabilitySlots ?? []);
        setTimingOnly(Boolean(base.timingOnlyMode));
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
  // Same picker as the create screen: tap the card, then search and pick the leaf in one tap.
  const categoryOptions = boundLeaves.map((c) => ({
    id: c.id,
    name: c.name,
    group: parentName(c.parentId) || "Top level",
    hint: `GST ${c.gstRatePct ?? product?.gstRatePct ?? 5}%`,
  }));

  const nameTaError = tamilFieldError(nameTa, 200);
  const descriptionErrors = LOCALIZED_LANGUAGES.map((language) =>
    localizedFieldError(language, descriptions[language], 4000),
  ).filter((error): error is string => Boolean(error));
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

  const saveMutation = useSellerMutation(
    async (resubmit: boolean) => {
      if (!product) throw new Error("This listing is not loaded yet.");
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
      return saveProductDetail(product.id, {
        name: name.trim(),
        nameTa: nameTa.trim(),
        description: description.trim(),
        descriptionTa: descriptionTa.trim(),
        // The listing in all five languages: the four boxes were filled from the English copy by
        // default and stay editable, and the gateway checks each script before storing the map.
        translations: localizedTranslations(
          { ta: nameTa, kn: nameKn, hi: nameHi, ml: nameMl },
          descriptions,
        ),
        ...(taxonomyCategoryId ? { taxonomyCategoryId } : {}),
        // Only the flag this sector's form shows is saved: editing a Mart listing never silently
        // rewrites a vegetarian/Rx flag its form could not see.
        ...(sector === "FOOD" ? { isVeg } : {}),
        ...(sector === "PHARMA" ? { isPrescription: isPrescription || drugSchedule !== "OTC", drugSchedule } : {}),
        hsnCode: hsnCode.trim(),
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
        timingOnlyMode: timingOnly,
        resubmit,
      });
    },
    {
      success: () =>
        returned ? "Changes saved and resubmitted for review" : "Changes saved",
      onSuccess: () => router.push("/seller/products"),
      errorTitle: "Could not save the listing",
    },
  );
  const saving = saveMutation.pending;

  async function save(resubmit: boolean) {
    if (!product) return;
    if (!name.trim()) {
      setShowErrors(true);
      return;
    }
    const badPack = packRows.find((r) => !(parseRupeesToPaisa(r.price) > 0));
    if (badPack) {
      setShowErrors(true);
      return;
    }
    await saveMutation.run(resubmit);
  }

  if (loading) {
    return (
      <SellerPageFrame title="Edit product" sub="Catalog">
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-32 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      </SellerPageFrame>
    );
  }

  if (missing || !product) {
    return (
      <SellerPageFrame title="Edit product" sub="Catalog">
        <Card>
          <EmptyState text="This listing could not be loaded. It may have been removed, or you are signed in as a different shop." />
        </Card>
        <Link href="/seller/products" className="mt-3 block text-center text-sm font-semibold text-info">
          Back to products
        </Link>
      </SellerPageFrame>
    );
  }

  const ready =
    name.trim().length >= 3 &&
    packRows.every((r) => parseRupeesToPaisa(r.price) > 0) &&
    !nameTaError &&
    descriptionErrors.length === 0;

  return (
    <SellerPageFrame
      title="Edit product"
      sub={[product.name, `${packs.length} pack${packs.length === 1 ? "" : "s"}`].join(" · ")}
      right={
        <span
          className={cn(
            "inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold",
            STATUS_CHIP[product.status].className,
          )}
        >
          {STATUS_CHIP[product.status].label}
        </span>
      }
      actionBar={
        <>
          <PrimaryButton
            className="flex-1 disabled:animate-none"
            disabled={saving || !ready}
            onClick={() => void save(returned)}
          >
            {saving ? "Saving…" : returned ? "Save & resubmit" : "Save changes"}
          </PrimaryButton>
          <PrimaryButton
            variant="outline"
            disabled={saving}
            onClick={() => router.push("/seller/products")}
          >
            Cancel
          </PrimaryButton>
        </>
      }
    >
      <div className="space-y-4">
        {product.reviewReason?.trim() ? (
          <section
            aria-label="Review feedback"
            className="flex gap-3 rounded-2xl border border-warning/30 bg-warning/10 p-4"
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
                Fix the points above, then use “Save &amp; resubmit”.
              </p>
            </div>
          </section>
        ) : null}

        <Section title="Product details">
          <TextField
            label="English name"
            value={name}
            onChange={setName}
            required
            error={showErrors && name.trim().length < 3 ? "At least 3 characters" : null}
          />
          <AutoTransliterateFields
            baseId="product-name"
            label="Name"
            english={name}
            maxLength={200}
            value={{ nameTa, nameKn, nameHi, nameMl }}
            onChange={(language, v) =>
              language === "ta"
                ? setNameTa(v)
                : language === "kn"
                  ? setNameKn(v)
                  : language === "hi"
                    ? setNameHi(v)
                    : setNameMl(v)
            }
          />
          <label className="block py-2">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              English description
            </span>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-[16px] outline-none focus:border-info md:text-sm"
            />
          </label>
          <DescriptionTranslationFields
            baseId="product-description"
            english={description}
            value={descriptions}
            onChange={(language, v) =>
              language === "ta"
                ? setDescriptionTa(v)
                : language === "kn"
                  ? setDescriptionKn(v)
                  : language === "hi"
                    ? setDescriptionHi(v)
                    : setDescriptionMl(v)
            }
          />
          <div className="py-2">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Category<span className="ml-0.5 text-brand">*</span>
            </span>
            <button
              type="button"
              onClick={() => setTaxPicker(true)}
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-left"
            >
              <span className="min-w-0">
                <span
                  className={cn(
                    "block truncate text-sm",
                    !selectedLeaf && "text-muted-foreground",
                  )}
                >
                  {selectedLeaf ? selectedLeaf.name : "Pick a sub-category"}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {selectedLeaf
                    ? `${parentName(selectedLeaf.parentId) || "Top level"} · GST ${
                        selectedLeaf.gstRatePct ?? product?.gstRatePct ?? 5
                      }%`
                    : `${boundLeaves.length} sub-categor${boundLeaves.length === 1 ? "y" : "ies"} under this shop`}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          </div>
          {outsideBound ? (
            <p className="text-[11px] text-brand">
              This listing is outside {boundCategoryName || "your registered category"} and cannot be saved
              until it moves to one of its sub-categories.
            </p>
          ) : null}
          <div className="space-y-1.5 pt-2">
            <span className="block text-xs font-medium text-muted-foreground">Cover photo (1:1)</span>
            <ImageUploader image={image} onChange={setImage} />
          </div>
          {/* Each sector authors only the flag its own shoppers read: a Mart listing has neither,
              and the save payload carries only the toggle this form shows. */}
          {sector === "FOOD" ? (
            <div className="flex items-center justify-between border-t border-border pt-3">
              <span className="text-sm">Vegetarian</span>
              <Toggle checked={isVeg} onChange={setIsVeg} label="Vegetarian" />
            </div>
          ) : null}
          {sector === "PHARMA" ? (
            <>
              <div className="flex items-center justify-between border-t border-border pt-3">
                <span className="text-sm">Prescription required</span>
                <Toggle
                  checked={isPrescription}
                  onChange={setIsPrescription}
                  label="Prescription required"
                />
              </div>
              <label className="block border-t border-border pt-3">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Drug schedule</span>
                <select
                  value={drugSchedule}
                  onChange={(e) => setDrugSchedule(e.target.value)}
                  className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm outline-none focus:border-info"
                >
                  <option value="OTC">OTC</option>
                  <option value="H">H</option>
                  <option value="H1">H1</option>
                  <option value="X">X</option>
                </select>
              </label>
            </>
          ) : null}
          <label className="block border-t border-border pt-3">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              HSN code (GST, 4-8 digits)
            </span>
            <input
              value={hsnCode}
              onChange={(e) => setHsnCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
              inputMode="numeric"
              placeholder="e.g. 3004"
              className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm outline-none focus:border-info"
            />
          </label>
        </Section>

        <Section
          title="Packs & price"
          hint="Every pack of this product is reviewed and updated together."
        >
          <PackRows
            rows={packRows}
            onChange={changeRows}
            unitOptions={(product.allowedUnits as NetUnit[] | undefined) ?? ["piece", "g", "ml"]}
            sizeChips={(product.packSizeSpecs as string[] | undefined) ?? []}
            removable={packRows.length > 1}
            showErrors={showErrors}
            mrpFirst
          />
        </Section>

        <Section
          title="Selling hours"
          hint="Applies when you save changes — updating the timing window never sends the listing back for review."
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
          <label className="mt-3 flex items-start gap-2.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={timingOnly}
              onChange={(e) => setTimingOnly(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-brand"
            />
            <span>
              <span className="font-semibold text-foreground">Timing-only availability</span> — the
              item is orderable only inside the windows above, ignoring the store's opening hours.
            </span>
          </label>
        </Section>

        <Section title="Review">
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
        </Section>

        <Link
          href="/seller/products/trash"
          className="flex items-center justify-center gap-2 py-2 text-xs font-semibold text-muted-foreground"
        >
          <Trash2 className="size-3.5" /> Removed listings move to the trash
        </Link>
      </div>

      <CategoryPicker
        open={taxPicker}
        onClose={() => setTaxPicker(false)}
        value={taxonomyCategoryId}
        options={categoryOptions}
        onChange={(id) => setTaxonomyCategoryId(id)}
        emptyNote="No sub-categories are configured for this shop yet. Ask an admin to add one."
      />
    </SellerPageFrame>
  );
}
