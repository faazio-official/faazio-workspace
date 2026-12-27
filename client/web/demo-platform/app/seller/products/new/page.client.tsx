"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Search } from "lucide-react";
import { PageHeader, Card, Sheet, RadioRow, TextField, Toggle, EmptyState, FixedActionBar } from "@/components/sellers/kit";
import { CategoryPicker } from "@/components/sellers/CategoryPicker";
import { ShopSetupGate } from "@/components/sellers/ShopStatusStrip";
import { AutoTransliterateFields } from "@/components/sellers/AutoTransliterateFields";
import {
  DescriptionTranslationFields,
  type TranslatedDescriptions,
} from "@/components/sellers/DescriptionTranslationFields";
import {
  LOCALIZED_LANGUAGES,
  localizedFieldError,
  localizedTranslations,
} from "@/lib/translationFields";
import { formatINR, parseRupeesToPaisa } from "@/lib/format";
import { createProduct, type CategoryRow, type SellerStoreSummary } from "@/lib/api";
import { AvailabilitySlotsEditor, type TimeSlot } from "@/components/sellers/AvailabilitySlotsEditor";
import { useCategoryTree, useProduct, useSellerScope } from "@/lib/api/hooks";
import { resolveLiveProductStoreId } from "@/lib/productStoreScope";
import { sectorLabel } from "@/lib/sector";
import { cn } from "@/lib/utils";
import { ImageUploader } from "@/components/patterns/ImageUploader";
import { tamilFieldError } from "@/lib/tamil";
import {
  NET_UNITS,
  deriveUnit,
  formatNetUnitLabel,
  formatPackSize,
  packTypeForNetUnit,
  packUnitForAllowed,
} from "@/lib/productOptions";
import { PackRows, emptyPackRow, type PackRowValue } from "@/components/sellers/PackRows";
import type { NetUnit, PackType, Sector } from "@/data/types";

/** One page, three stacked sections — no wizard step gate. Order is the order sellers fill in. */
const SECTION_IDS = ["sec-category", "sec-basics", "sec-pricing"] as const;
const SECTION_LABELS = ["Category", "Basics", "Pack & price"] as const;

/** Statutory rates mirrored from tax.platform_settings; the gateway remains authoritative. */
const PLATFORM_GST_PCT = 18;
const TCS_PCT = 1;
const TDS_PCT = 0.1;

function Chip({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1.5 text-xs font-semibold",
        active
          ? "border-foreground bg-foreground text-background"
          : "border-border bg-card text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * A numbered section of the single-page form. `missing` is recomputed on every render by the
 * parent, so the badge, the section footer and the submit gate always agree.
 */
function Section({
  id,
  index,
  title,
  hint,
  missing,
  showErrors,
  children,
}: {
  id: string;
  index: number;
  title: string;
  hint?: string;
  missing: string[];
  showErrors: boolean;
  children: React.ReactNode;
}) {
  const ready = missing.length === 0;
  return (
    <section id={id} className="scroll-mt-16 space-y-2">
      <div className="flex items-start gap-2.5 px-1 pt-3">
        <span
          aria-hidden
          className={cn(
            "mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold",
            ready ? "bg-foreground text-background" : "border border-border bg-card text-muted-foreground",
          )}
        >
          {ready ? <Check className="h-3.5 w-3.5" /> : index}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold leading-6">{title}</h2>
          {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
        </div>
        {!ready && showErrors ? (
          <span className="mt-1 shrink-0 rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-semibold text-brand">
            {missing.length} left
          </span>
        ) : null}
      </div>
      {children}
      {showErrors && !ready ? (
        <ul className="space-y-0.5 px-2 pt-0.5 text-[11px] text-brand">
          {missing.map((m) => (
            <li key={m}>· {m}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Everything the form needs that the route resolves (scope + category tree), so it stays presentational. */
export interface ProductFormProps {
  sellerId: string;
  stores: SellerStoreSummary[];
  activeStore: SellerStoreSummary | null;
  storesLoading: boolean;
  sector: Sector;
  leaves: CategoryRow[];
  taxonomyParentName: (id: string | null) => string;
}

export function ProductFormView({
  sellerId,
  stores,
  activeStore,
  storesLoading,
  sector,
  leaves,
  taxonomyParentName,
}: ProductFormProps) {
  const router = useRouter();
  const [storeId, setStoreId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Server rejection message (e.g. a 409 duplicate_variant_label) shown above the Save button.
  const [submitError, setSubmitError] = useState("");
  useEffect(() => {
    if (storesLoading) return;
    setStoreId((current) =>
      resolveLiveProductStoreId(stores, [current, activeStore?.storeId]),
    );
  }, [stores, storesLoading, activeStore?.storeId]);
  const [showErrors, setShowErrors] = useState(false);
  const [taxonomyCategoryId, setTaxonomyCategoryId] = useState("");
  const [taxonomyName, setTaxonomyName] = useState("");

  const liveStores = stores.filter((store) => store.isLive);
  const pickedStore = storeId ? stores.find((s) => s.storeId === storeId) : undefined;
  const selectedStoreIsLive = pickedStore?.isLive === true;

  const [sectorForCategory, setSectorForCategory] = useState("");
  useEffect(() => {
    if (sectorForCategory && sectorForCategory !== sector) {
      setTaxonomyCategoryId("");
      setTaxonomyName("");
    }
    setSectorForCategory(sector);
  }, [sector, sectorForCategory]);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [nameTa, setNameTa] = useState("");
  // The same name in Kannada, Hindi and Malayalam (0214): the row fills all four from the English
  // name by default and every box stays editable.
  const [nameKn, setNameKn] = useState("");
  const [nameHi, setNameHi] = useState("");
  const [nameMl, setNameMl] = useState("");
  const [descriptionTa, setDescriptionTa] = useState("");
  const [descriptionKn, setDescriptionKn] = useState("");
  const [descriptionHi, setDescriptionHi] = useState("");
  const [descriptionMl, setDescriptionMl] = useState("");
  // The four description boxes fill from the English copy by default and stay editable, the same
  // contract as the four name boxes.
  const descriptions = useMemo<TranslatedDescriptions>(
    () => ({ ta: descriptionTa, kn: descriptionKn, hi: descriptionHi, ml: descriptionMl }),
    [descriptionTa, descriptionKn, descriptionHi, descriptionMl],
  );
  const descriptionErrors = LOCALIZED_LANGUAGES.map((language) =>
    localizedFieldError(language, descriptions[language], 4000),
  ).filter((error): error is string => Boolean(error));
  const [unit, setUnit] = useState("1 unit");
  const [image, setImage] = useState<string | null>(null);
  const [isPrescription, setIsPrescription] = useState(false);
  const [drugSchedule, setDrugSchedule] = useState("OTC");
  const [hsnCode, setHsnCode] = useState("");
  // Compact pack rows: row 1 is the listing's own pack; rows 2+ become variant-group options.
  const [packRows, setPackRows] = useState<PackRowValue[]>(() => [{ ...emptyPackRow(), sameAsPrice: false }]);
  // Selling windows (0195): empty = inherit the picked store's open/close hours.
  const [slots, setSlots] = useState<TimeSlot[]>([]);

  const [storage, setStorage] = useState("");
  const [ingredients, setIngredients] = useState("");
  const [saltComposition, setSaltComposition] = useState("");

  const [variantOf, setVariantOf] = useState("");
  const [variantLabel, setVariantLabel] = useState("");
  const sourceProduct = useProduct(variantOf);
  const prefilledVariant = useRef(false);

  // Read `?variantOf=` without useSearchParams (keeps this page a plain client component).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("variantOf") ?? "";
    setVariantOf(id);
  }, []);

  // Prefill from the product the seller chose to duplicate as a variant.
  useEffect(() => {
    if (!sourceProduct || prefilledVariant.current || storesLoading) return;
    prefilledVariant.current = true;
    setStoreId(
      resolveLiveProductStoreId(stores, [sourceProduct.storeId, storeId, activeStore?.storeId]),
    );
    setTaxonomyCategoryId(sourceProduct.taxonomyCategoryId ?? "");
    setTaxonomyName(sourceProduct.category ?? "");
    setName(sourceProduct.name);
    setDescription(sourceProduct.description ?? "");
    setPackRows([
      {
        qty: sourceProduct.netQty ? String(sourceProduct.netQty) : "",
        unit: (sourceProduct.netUnit ?? "") as NetUnit | "",
        price: sourceProduct.pricePaisa ? String(sourceProduct.pricePaisa / 100) : "",
        mrp: sourceProduct.mrpPaisa ? String(sourceProduct.mrpPaisa / 100) : "",
        sameAsPrice: false,
        inStock: true,
      },
    ]);
    setIsPrescription(sourceProduct.isPrescription);
    setDrugSchedule(sourceProduct.drugSchedule ?? "OTC");
    setHsnCode(sourceProduct.hsnCode ?? "");
    setVariantLabel(sourceProduct.variantLabel ?? "");
    setUnit(sourceProduct.unit);
  }, [activeStore?.storeId, sourceProduct, storeId, stores, storesLoading]);

  const [storePicker, setStorePicker] = useState(false);
  const [taxPicker, setTaxPicker] = useState(false);

  const mainRow = packRows[0] ?? emptyPackRow();
  const pricePaisa = parseRupeesToPaisa(mainRow.price);
  const mrpPaisa = parseRupeesToPaisa(mainRow.mrp);
  const mainPackType = packTypeForNetUnit(mainRow.unit);
  const derivedUnit = deriveUnit(mainPackType, Number(mainRow.qty) || undefined, mainRow.unit);
  const selectedLeaf = leaves.find((c) => c.id === taxonomyCategoryId);
  const taxRatePct = selectedLeaf?.gstRatePct ?? 5;
  const feePct = pickedStore?.platformFeePct ?? 0;

  // Pack vocabulary of the selected leaf (`0186`): its size chips and the units it may be sold in.
  const packSizeSpecs = selectedLeaf?.packSizeSpecs ?? [];
  const allowedNetUnits = useMemo(() => {
    const mapped = (selectedLeaf?.allowedUnits ?? [])
      .map((label) => packUnitForAllowed(label)?.netUnit)
      .filter((u): u is NetUnit => Boolean(u));
    return Array.from(new Set(mapped));
  }, [selectedLeaf]);

  // Rows 2+ are the extra packs; a full set of valid rows becomes one variant group.
  const unitChoices = useMemo<NetUnit[]>(
    () => (allowedNetUnits.length > 0 ? allowedNetUnits : NET_UNITS.map((n) => n.value)),
    [allowedNetUnits],
  );
  const validExtraRows = packRows.slice(1).filter(
    (r) => r.unit && Number(r.qty) > 0 && parseRupeesToPaisa(r.price) > 0,
  );
  const multiPack = validExtraRows.length > 0;

  // The gateway allows one pack label per listing (products_variant_group_label_uidx). Catch a
  // repeated size (or one already used by the product being extended) here, inline, before submit.
  const activePackLabels = packRows
    .filter((r) => r.unit && Number(r.qty) > 0)
    .map((r) => formatPackSize(Number(r.qty), r.unit));
  const duplicatePackLabel = (() => {
    const seen = new Set<string>();
    for (const label of activePackLabels) {
      const key = label.trim().toLowerCase();
      if (seen.has(key)) return label;
      seen.add(key);
    }
    return "";
  })();
  const sourceVariantLabel = (sourceProduct?.variantLabel ?? "").trim();
  const submittedLabels = multiPack ? activePackLabels : [variantLabel.trim() || derivedUnit];
  const sourceLabelTaken =
    variantOf !== "" &&
    sourceVariantLabel !== "" &&
    submittedLabels.some((label) => label.trim().toLowerCase() === sourceVariantLabel.toLowerCase());
  const packConflict = duplicatePackLabel
    ? `Two packs share the size "${duplicatePackLabel}"`
    : sourceLabelTaken
      ? `"${sourceVariantLabel}" already exists on this product`
      : "";

  // 0192 — a Mart shop sells only under the root category it registered for. The console mirrors the
  // gateway rule, so the seller is never offered a leaf the API would refuse with 403.
  const boundCategoryId = sector === "MART" ? activeStore?.sellerCategoryId ?? "" : "";
  const boundCategoryName = activeStore?.sellerCategoryName ?? "";
  // One live store is unambiguous and already picked for the seller, so the store card stays hidden;
  // it only appears when a real choice exists (or none does, so the gap is visible instead of silent).
  const needsStoreChoice = liveStores.length !== 1;
  const boundLeaves = useMemo(
    () => (boundCategoryId ? leaves.filter((c) => c.parentId === boundCategoryId) : leaves),
    [leaves, boundCategoryId],
  );
  // A one-leaf root (e.g. Milk Dairy) needs no picker at all: pick it for the seller.
  useEffect(() => {
    const only = boundLeaves.length === 1 ? boundLeaves[0] : undefined;
    if (!boundCategoryId || taxonomyCategoryId || !only) return;
    setTaxonomyCategoryId(only.id);
    setTaxonomyName(only.name);
  }, [boundCategoryId, boundLeaves, taxonomyCategoryId]);
  // One picker for every listing form: each leaf with the section it sits under and its GST rate.
  const categoryOptions = boundLeaves.map((c) => ({
    id: c.id,
    name: c.name,
    group: taxonomyParentName(c.parentId) || "Top level",
    hint: `GST ${c.gstRatePct ?? 5}%`,
  }));

  const taxablePaisa =
    taxRatePct > 0 ? Math.round((pricePaisa * 100) / (100 + taxRatePct)) : pricePaisa;
  const productTaxPaisa = pricePaisa - taxablePaisa;
  const commissionPaisa = Math.round((pricePaisa * feePct) / 100);
  const platformGstPaisa = Math.round((commissionPaisa * PLATFORM_GST_PCT) / 100);
  const tcsPaisa = Math.round((pricePaisa * TCS_PCT) / 100);
  const tdsPaisa = Math.round((pricePaisa * TDS_PCT) / 100);
  const sellerNetPaisa = pricePaisa - commissionPaisa - tcsPaisa - tdsPaisa;
  const discountPct = mrpPaisa > pricePaisa ? Math.round(((mrpPaisa - pricePaisa) / mrpPaisa) * 100) : 0;

  // Every required field, grouped by the section that renders it. Empty array = section is done.
  const sections = [
    {
      id: SECTION_IDS[0],
      label: SECTION_LABELS[0],
      missing: [
        storesLoading || selectedStoreIsLive ? "" : "Choose a live store that stocks this listing",
        taxonomyCategoryId ? "" : "Choose a category leaf",
      ].filter(Boolean),
    },
    {
      id: SECTION_IDS[1],
      label: SECTION_LABELS[1],
      missing: [
        name.trim().length > 2 ? "" : "Product name needs at least 3 characters",
        description.trim().length > 5 ? "" : "Description needs at least 6 characters",
        image ? "" : "Add the product photo",
        tamilFieldError(nameTa, 200) ?? "",
        ...descriptionErrors,
      ].filter(Boolean),
    },
    {
      id: SECTION_IDS[2],
      label: SECTION_LABELS[2],
      missing: [
        mrpPaisa > 0 ? "" : "Enter an MRP above ₹0",
        pricePaisa > 0 ? "" : "Enter a selling price above ₹0",
        mrpPaisa <= 0 || pricePaisa <= 0 || mrpPaisa >= pricePaisa
          ? ""
          : "MRP must be at least the selling price",
        packRows.some((r) => !(parseRupeesToPaisa(r.mrp) > 0)) ? "Enter an MRP for every pack" : "",
        mainRow.unit && Number(mainRow.qty) > 0 ? "" : "Pick the pack size",
        packConflict ? `${packConflict} — pick a different size` : "",
      ].filter(Boolean),
    },
  ];
  const totalMissing = sections.reduce((n, s) => n + s.missing.length, 0);
  const allValid = totalMissing === 0;

  function jumpTo(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function submit() {
    if (submitting) return;
    if (storesLoading) {
      toast.error("Stores are still loading", { description: "Wait for your live stores to load, then submit again." });
      return;
    }
    const firstMissing = sections.find((s) => s.missing.length > 0);
    if (firstMissing) {
      setShowErrors(true);
      jumpTo(firstMissing.id);
      toast.error("Not ready to submit", { description: firstMissing.missing[0] });
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const variantGroupId = variantOf ? sourceProduct?.variantGroupId || variantOf : undefined;
      await createProduct({
        sellerId,
        storeId,
        name: name.trim(),
        description: description.trim(),
        nameTa: nameTa.trim(),
        descriptionTa: descriptionTa.trim(),
        // The listing in all five languages: filled from the English copy by default and still
        // editable, with the gateway checking each script before it stores the map.
        translations: localizedTranslations(
          { ta: nameTa, kn: nameKn, hi: nameHi, ml: nameMl },
          descriptions,
        ),
        sector,
        category: taxonomyName.trim(),
        taxonomyCategoryId,
        emoji: "",
        imageUrl: image ?? "",
        unit: derivedUnit || unit,
        pricePaisa,
        mrpPaisa,
        ...(mainPackType
          ? { packType: mainPackType, netQty: Number(mainRow.qty), netUnit: (mainRow.unit || "piece") as NetUnit }
          : {}),
        ...(variantGroupId ? { variantGroupId, variantLabel: variantLabel.trim() || derivedUnit } : {}),
        // Two or more rows become one variant group on the gateway: option 1 is the main pack row,
        // the rest are the extra pack rows. All share the same group id.
        ...(multiPack
          ? {
              variantGroupId: variantGroupId ?? (variantOf || ""),
              options: [
                {
                  packType: mainPackType || undefined,
                  netQty: Number(mainRow.qty),
                  netUnit: (mainRow.unit || "piece") as NetUnit,
                  // Same formatter as the extra packs so the server and the shopper see one label.
                  variantLabel: formatPackSize(Number(mainRow.qty), mainRow.unit),
                  pricePaisa,
                  mrpPaisa,
                  inStock: mainRow.inStock,
                },
                ...validExtraRows.map((r) => {
                  const rowPrice = parseRupeesToPaisa(r.price);
                  return {
                    packType: packTypeForNetUnit(r.unit) || undefined,
                    netQty: Number(r.qty),
                    netUnit: r.unit as NetUnit,
                    variantLabel: formatPackSize(Number(r.qty), r.unit),
                    pricePaisa: rowPrice,
                    mrpPaisa: parseRupeesToPaisa(r.mrp),
                    inStock: r.inStock,
                  };
                }),
              ],
            }
          : {}),
        attributes: {
          ...(ingredients.trim() ? { ingredients: ingredients.trim() } : {}),
          ...(sector === "PHARMA" && saltComposition.trim() ? { saltComposition: saltComposition.trim() } : {}),
          ...(storage.trim() ? { storage: storage.trim() } : {}),
        },
        // A seller listing is never a Food dish (Food shops list dishes in Menu), so only the
        // pharmacy's Rx flag is authored here and a Mart product is never created as vegetarian.
        isVeg: false,
        isPrescription: sector === "PHARMA" ? isPrescription || drugSchedule !== "OTC" : false,
        ...(sector === "PHARMA" ? { drugSchedule } : {}),
        ...(hsnCode.trim() ? { hsnCode: hsnCode.trim() } : {}),
        ...(slots.length > 0 ? { availabilitySlots: slots } : {}),
        status: "PENDING_REVIEW",
      });
      // Per-pack stock + ETA is written by createProduct for every created option row.
      toast.success("Product submitted for review");
      router.push("/seller/products");
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "The server rejected the listing. Please try again.";
      setSubmitError(message);
      toast.error("Could not submit listing", { description: message });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <PageHeader title="List a new product" sub={`One page · ${sectorLabel(sector)}`} />

      <div className="px-4 pt-2">
        <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
          {sections.map((s, i) => {
            const ready = s.missing.length === 0;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => jumpTo(s.id)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold",
                  ready
                    ? "border-success/40 bg-success/10 text-success"
                    : showErrors
                      ? "border-brand/40 bg-brand/10 text-brand"
                      : "border-border bg-card text-muted-foreground",
                )}
              >
                <span className="opacity-60">{i + 1}</span>
                {s.label}
              </button>
            );
          })}
        </div>
        {variantOf ? (
          <p className="px-1 pt-2 text-[11px] text-info">Adding a variant of {sourceProduct?.name ?? "an existing listing"}</p>
        ) : null}
      </div>

      <div className="space-y-3 px-4 pt-1 pb-40">
        <Section
          id={sections[0]!.id}
          index={1}
          title="Category"
          hint="Where the listing sits in the store and which GST it carries."
          missing={sections[0]!.missing}
          showErrors={showErrors}
        >
          {needsStoreChoice ? (
            <Card onClick={() => setStorePicker(true)} className="cursor-pointer">
              <p className="text-xs font-medium text-muted-foreground">
                Store<span className="ml-0.5 text-brand">*</span>
              </p>
              <p className="mt-1 text-sm font-semibold">
                {pickedStore?.name ?? "Pick a live store that stocks this listing"}
              </p>
              {pickedStore ? (
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {pickedStore.isLive ? "Live" : "Offline"} · platform fee {feePct}%
                </p>
              ) : null}
            </Card>
          ) : null}
          <Card onClick={() => setTaxPicker(true)} className="cursor-pointer">
            <p className="text-xs font-medium text-muted-foreground">
              Sub-category<span className="ml-0.5 text-brand">*</span>
            </p>
            <p className="mt-1 text-sm font-semibold">{taxonomyName || "Pick a sub-category"}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {boundCategoryId
                ? `${boundCategoryName || "Your registered category"} · GST ${taxRatePct}%`
                : `Leaf only — sets the home rail / drill-in and its mandatory GST (${taxRatePct}%).`}
            </p>
          </Card>
        </Section>

        <Section
          id={sections[1]!.id}
          index={2}
          title="Basics"
          hint="What the shopper reads and sees first."
          missing={sections[1]!.missing}
          showErrors={showErrors}
        >
          <Card>
            <div className="md:grid md:grid-cols-2 md:gap-x-4">
              <TextField
                label="Product name"
                value={name}
                onChange={setName}
                required
                error={showErrors && name.trim().length <= 2 ? "At least 3 characters" : null}
              />
            </div>
            <div>
              <AutoTransliterateFields
                baseId="product-name"
                label="Product name"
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
            </div>
            <TextField
              label="Description"
              value={description}
              onChange={setDescription}
              required
              error={showErrors && description.trim().length <= 5 ? "At least 6 characters" : null}
            />
            <div>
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
            </div>
            <div
              className={cn(
                "rounded-xl border border-dashed p-3",
                showErrors && !image ? "border-brand" : "border-border",
              )}
            >
              <ImageUploader image={image} onChange={setImage} />
              {!image && (
                <p className="mt-2 text-[11px] text-brand">
                  The product photo is required before this listing can go live.
                </p>
              )}
            </div>
            {sector === "PHARMA" && (
              <>
                <div className="flex items-center justify-between border-t border-border py-3 last:border-0">
                  <span className="text-sm font-medium">Prescription required</span>
                  <Toggle label="Prescription required" checked={isPrescription} onChange={setIsPrescription} />
                </div>
                <label className="block border-t border-border py-3">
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
            )}
            <label className="block border-t border-border py-3">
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
          </Card>
        </Section>

        <Section
          id={sections[2]!.id}
          index={3}
          title="Pack & price"
          hint="MRP is required for every pack; shoppers pay the selling price, GST already inside it."
          missing={sections[2]!.missing}
          showErrors={showErrors}
        >
          <Card>
            <p className="mb-2 text-sm font-bold">Packs &amp; prices</p>
            <p className="mb-3 text-[11px] text-muted-foreground">
              Add one or more pack sizes (e.g. 1 L, 500 ml). Shoppers pick from these options when
              adding to cart.
            </p>
            <PackRows
              rows={packRows}
              onChange={setPackRows}
              unitOptions={unitChoices}
              sizeChips={packSizeSpecs}
              removable
              showErrors={showErrors}
              requireMrp
              mrpFirst
            />
            {allowedNetUnits.length > 0 ? (
              <p className="mt-2 text-[11px] text-muted-foreground">
                {selectedLeaf?.name} is sold in{" "}
                {allowedNetUnits.map((u) => formatNetUnitLabel(u)).join(", ")}.
              </p>
            ) : null}
            {mrpPaisa > pricePaisa && pricePaisa > 0 ? (
              <p className="mt-2 text-[12px] font-semibold text-success">
                Shoppers see ₹{mrpPaisa / 100} struck through, ₹{pricePaisa / 100} and{" "}
                {Math.round(((mrpPaisa - pricePaisa) / mrpPaisa) * 100)}% OFF.
              </p>
            ) : null}
            <div className="mt-3 rounded-xl border border-border bg-muted/40 px-3 py-3">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  GST rate (from the category)
                </p>
                <p className="text-sm font-bold">{taxRatePct}%</p>
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Not selectable — the category leaf sets it.
              </p>
            </div>
            {pricePaisa > 0 && (
              <DeductionsCard
                pricePaisa={pricePaisa}
                taxablePaisa={taxablePaisa}
                productTaxPaisa={productTaxPaisa}
                commissionPaisa={commissionPaisa}
                platformGstPaisa={platformGstPaisa}
                tcsPaisa={tcsPaisa}
                tdsPaisa={tdsPaisa}
                sellerNetPaisa={sellerNetPaisa}
                feePct={feePct}
              />
            )}
          </Card>

          <Card>
            <AvailabilitySlotsEditor
              slots={slots}
              onChange={setSlots}
              storeWindow={
                pickedStore ? { openTime: pickedStore.openTime, closeTime: pickedStore.closeTime } : undefined
              }
              showErrors={false}
            />
          </Card>

          <Card>
            <p className="text-sm font-bold">Multi-pack</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Use <b>+ Add pack</b> above to sell the same item in several sizes — e.g. ₹70 / 1 L and
              ₹35 / 500 ml. Each row becomes one option the shopper picks in the app
              (&ldquo;Choose an option&rdquo;).
            </p>
          </Card>
        </Section>

        <p className="px-2 text-[11px] text-muted-foreground">
          On submit the listing goes to <b>PENDING_REVIEW</b> — an admin approves it before shoppers see it.
          <br />
          Stock is one <b>In stock</b> toggle per pack row above; delivery ETA is platform-owned (30 minutes
          by default).
        </p>
      </div>

      <FixedActionBar className="flex-col items-stretch gap-1.5">
        {submitError || packConflict ? (
          <p role="alert" className="w-full text-[11px] font-semibold text-destructive">
            {submitError || `${packConflict} — pick a different size`}
          </p>
        ) : null}
        <div className="flex w-full gap-2">
          <div className="hidden flex-1 flex-col justify-center sm:flex">
            <p className="text-[11px] font-semibold">
              {allValid ? "All required fields are filled" : `${totalMissing} required field${totalMissing === 1 ? "" : "s"} left`}
            </p>
            <p className="text-[10px] text-muted-foreground">
              Nothing is saved until you submit.
            </p>
          </div>
          <button
            disabled={submitting || storesLoading}
            onClick={() => void submit()}
            className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40 sm:flex-none sm:px-6"
          >
            {submitting ? "Submitting..." : "Submit for review"}
          </button>
        </div>
      </FixedActionBar>

      <Sheet open={storePicker} onClose={() => setStorePicker(false)} title="Store">
        {storesLoading ? (
          <p className="py-3 text-sm text-muted-foreground">Loading your stores…</p>
        ) : liveStores.length === 0 ? (
          <div className="py-3">
            <p className="text-sm font-medium">No live stores available</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Turn on a store in Stores before submitting a product.
            </p>
            <Link
              href="/seller/stores"
              onClick={() => setStorePicker(false)}
              className="mt-3 inline-block text-sm font-semibold text-info"
            >
              Open Stores
            </Link>
          </div>
        ) : (
          liveStores.map((s) => (
            <RadioRow
              key={s.storeId}
              label={s.name}
              sub="Live"
              checked={storeId === s.storeId}
              onClick={() => {
                setStoreId(s.storeId);
                setStorePicker(false);
              }}
            />
          ))
        )}
      </Sheet>

      <CategoryPicker
        open={taxPicker}
        onClose={() => setTaxPicker(false)}
        value={taxonomyCategoryId}
        options={categoryOptions}
        placeholder="Search sub-categories"
        emptyText="No sub-category matches that search."
        emptyNote={
          boundCategoryId
            ? `${boundCategoryName || "Your assigned category"} has no sub-category yet. Ask an admin to add one.`
            : `No sub-categories are configured for ${sectorLabel(sector)} yet. Ask an admin to add one.`
        }
        onChange={(id, name) => {
          setTaxonomyCategoryId(id);
          setTaxonomyName(name);
        }}
      />
    </>
  );
}

function NewProduct() {
  const { sellerId, stores, activeStore, loading } = useSellerScope();
  const sector: Sector = activeStore?.sector ?? "MART";
  const tree = useCategoryTree(sector);
  // Selectable listings are sub-categories only (strict two-level taxonomy): a top-level root is a
  // container. A row that itself has children is a legacy level-3 node and is never offered.
  const leaves = useMemo(() => {
    const parents = new Set(tree.map((c) => c.parentId).filter((id): id is string => Boolean(id)));
    return tree.filter((c) => c.parentId !== null && !parents.has(c.id));
  }, [tree]);
  const taxonomyParentName = (id: string | null) =>
    id ? tree.find((c) => c.id === id)?.name ?? "" : "";

  if (!loading && stores.length === 0) {
    return (
      <>
        <PageHeader title="List a new product" sub="Catalog" />
        <div className="px-4 pt-4">
          <Card>
            <EmptyState
              icon={<span className="text-3xl">🏪</span>}
              text="Listings belong to a shop. Create your first vendor first, then come back to list products."
            />
            <Link
              href="/seller/onboarding"
              className="block rounded-xl bg-foreground py-3 text-center text-sm font-semibold text-background"
            >
              Create a shop
            </Link>
          </Card>
        </div>
      </>
    );
  }

  // A Food shop has no catalogue listing: its items are `directory.menus` dishes, built in the menu
  // builder and read by the restaurant menu card. The gateway refuses a FOOD store here
  // (409 food_shop_uses_menu), so the portal sends the seller to the right screen instead of letting
  // them fill the whole form and fail on submit.
  if (!loading && sector === "FOOD") {
    return (
      <>
        <PageHeader title="List a new product" sub="Menu" />
        <div className="px-4 pt-4">
          <Card>
            <EmptyState
              icon={<span className="text-3xl">🍽️</span>}
              text="A Food shop lists dishes in its menu, not in Products. Build the dish in Menu so it appears on the restaurant's menu card."
            />
            <Link
              href="/seller/menus"
              className="block rounded-xl bg-foreground py-3 text-center text-sm font-semibold text-background"
            >
              Open Menu
            </Link>
          </Card>
        </div>
      </>
    );
  }

  return (
    <ProductFormView
      sellerId={sellerId}
      stores={stores}
      activeStore={activeStore}
      storesLoading={loading}
      sector={sector}
      leaves={leaves}
      taxonomyParentName={taxonomyParentName}
    />
  );
}

interface DeductionsProps {
  pricePaisa: number;
  taxablePaisa: number;
  productTaxPaisa: number;
  commissionPaisa: number;
  platformGstPaisa: number;
  tcsPaisa: number;
  tdsPaisa: number;
  sellerNetPaisa: number;
  feePct: number;
}

function DeductionsCard({
  pricePaisa,
  taxablePaisa,
  productTaxPaisa,
  commissionPaisa,
  platformGstPaisa,
  tcsPaisa,
  tdsPaisa,
  sellerNetPaisa,
  feePct,
}: DeductionsProps) {
  const rows: Array<[string, string, string?]> = [
    ["Customer pays (GST incl.)", formatINR(pricePaisa)],
    ["Taxable value", formatINR(taxablePaisa)],
    ["Product GST (remitted by you)", formatINR(productTaxPaisa)],
    [`Platform fee (${feePct}%)`, `− ${formatINR(commissionPaisa)}`, "withheld"],
    ["GST on platform fee (18%)", formatINR(platformGstPaisa), "platform liability"],
    ["TCS (1%)", `− ${formatINR(tcsPaisa)}`, "withheld"],
    ["TDS (0.1%)", `− ${formatINR(tdsPaisa)}`, "withheld"],
  ];
  return (
    <div className="mt-3 rounded-xl border border-border">
      <div className="border-b border-border px-3 py-2">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">What you keep (per unit)</p>
      </div>
      <dl className="divide-y divide-border">
        {rows.map(([label, value, hint]) => (
          <div key={label} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
            <dt>
              {label}
              {hint ? <span className="ml-1 text-[11px] text-muted-foreground">({hint})</span> : null}
            </dt>
            <dd className="num font-medium">{value}</dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 px-3 py-2 text-[13px] font-semibold">
          <dt>Net seller payout per unit</dt>
          <dd className="num">{formatINR(sellerNetPaisa)}</dd>
        </div>
      </dl>
      <p className="px-3 py-2 text-[11px] text-muted-foreground">
        Estimate using your shop&apos;s fee and the approved GST rate. The gateway recomputes the final split at settlement.
      </p>
    </div>
  );
}

// 0232: a seller whose phone is unverified or whose agreements are unsigned cannot create a product
// — the gateway refuses the write with 403 setup_incomplete, and this gate says why before the form
// is filled in. A missing GSTIN or document never blocks a product.
function NewProductGated() {
  return (
    <ShopSetupGate kind="product">
      <NewProduct />
    </ShopSetupGate>
  );
}

export default NewProductGated;
