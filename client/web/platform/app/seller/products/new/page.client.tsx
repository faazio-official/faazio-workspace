"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Search } from "lucide-react";
import { PageHeader, Card, Sheet, RadioRow, TextField, Toggle, EmptyState, FixedActionBar } from "@/components/sellers/kit";
import { formatINR, parseRupeesToPaisa } from "@/lib/format";
import { createProduct, updateStock, type CategoryRow, type SellerStoreSummary } from "@/lib/api";
import { useCategoryTree, useProduct, useSellerScope } from "@/lib/api/hooks";
import { sectorLabel } from "@/lib/sector";
import { cn } from "@/lib/utils";
import { ImageUploader } from "@/components/patterns/ImageUploader";
import { tamilFieldError } from "@/lib/tamil";
import {
  NET_UNITS,
  PACK_TYPES,
  RETURN_POLICIES,
  deriveUnit,
  lockedNetUnit,
} from "@/lib/productOptions";
import type { NetUnit, PackType, Sector } from "@/data/types";

/** One page, four stacked sections — no wizard step gate. Order is the order sellers fill in. */
const SECTION_IDS = ["sec-category", "sec-basics", "sec-pricing", "sec-compliance"] as const;
const SECTION_LABELS = ["Category", "Basics", "Pack & price", "Compliance & stock"] as const;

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
  sector: Sector;
  leaves: CategoryRow[];
  taxonomyParentName: (id: string | null) => string;
}

export function ProductFormView({
  sellerId,
  stores,
  activeStore,
  sector,
  leaves,
  taxonomyParentName,
}: ProductFormProps) {
  const router = useRouter();
  const [storeId, setStoreId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    if (!storeId && activeStore) setStoreId(activeStore.storeId);
  }, [storeId, activeStore]);
  const [showErrors, setShowErrors] = useState(false);
  const [taxonomyCategoryId, setTaxonomyCategoryId] = useState("");
  const [taxonomyName, setTaxonomyName] = useState("");

  const pickedStore = storeId ? stores.find((s) => s.storeId === storeId) : undefined;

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
  const [descriptionTa, setDescriptionTa] = useState("");
  const nameTaError = tamilFieldError(nameTa, 200);
  const descriptionTaError = tamilFieldError(descriptionTa, 4000);
  const [brand, setBrand] = useState("");
  const [unit, setUnit] = useState("1 unit");
  const [images, setImages] = useState<string[]>([]);
  const [isVeg, setIsVeg] = useState(true);
  const [isPrescription, setIsPrescription] = useState(false);
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState("0");

  const [packType, setPackType] = useState<PackType | "">("");
  const [netQty, setNetQty] = useState("");
  const [netUnit, setNetUnit] = useState<NetUnit | "">("");
  const locked = lockedNetUnit(packType);
  useEffect(() => {
    if (locked) setNetUnit(locked);
  }, [locked]);
  const derivedUnit = deriveUnit(packType, Number(netQty) || undefined, netUnit);

  const [sameAsPrice, setSameAsPrice] = useState(true);
  const [mrp, setMrp] = useState("");

  const [countryOfOrigin, setCountryOfOrigin] = useState("India");
  const [manufacturerName, setManufacturerName] = useState("");
  const [manufacturerAddress, setManufacturerAddress] = useState("");
  const [packerName, setPackerName] = useState("");
  const [packerAddress, setPackerAddress] = useState("");
  const [shelfLifeDays, setShelfLifeDays] = useState("");
  const [storage, setStorage] = useState("");
  const [returnPolicy, setReturnPolicy] = useState(RETURN_POLICIES[0]!.value);
  const [highlights, setHighlights] = useState("");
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
    if (!sourceProduct || prefilledVariant.current) return;
    prefilledVariant.current = true;
    setStoreId(sourceProduct.storeId || storeId);
    setTaxonomyCategoryId(sourceProduct.taxonomyCategoryId ?? "");
    setTaxonomyName(sourceProduct.category ?? "");
    setName(sourceProduct.name);
    setDescription(sourceProduct.description ?? "");
    setBrand(sourceProduct.brand ?? "");
    setPackType(sourceProduct.packType ?? "");
    setNetQty(sourceProduct.netQty ? String(sourceProduct.netQty) : "");
    setNetUnit(sourceProduct.netUnit ?? "");
    setSameAsPrice(!sourceProduct.mrpPaisa);
    setMrp(sourceProduct.mrpPaisa ? String(sourceProduct.mrpPaisa / 100) : "");
    setIsVeg(sourceProduct.isVeg);
    setIsPrescription(sourceProduct.isPrescription);
    setVariantLabel(sourceProduct.variantLabel ?? "");
    setUnit(sourceProduct.unit);
  }, [sourceProduct, storeId]);

  const [storePicker, setStorePicker] = useState(false);
  const [taxPicker, setTaxPicker] = useState(false);
  const [taxQuery, setTaxQuery] = useState("");
  const [returnPicker, setReturnPicker] = useState(false);

  const pricePaisa = parseRupeesToPaisa(price);
  const mrpPaisa = sameAsPrice ? pricePaisa : parseRupeesToPaisa(mrp);
  const taxRatePct = leaves.find((c) => c.id === taxonomyCategoryId)?.gstRatePct ?? 5;
  const feePct = pickedStore?.platformFeePct ?? 0;

  const taxQueryNormalized = taxQuery.trim().toLowerCase();
  const filteredLeaves = taxQueryNormalized
    ? leaves.filter(
        (c) =>
          c.name.toLowerCase().includes(taxQueryNormalized) ||
          taxonomyParentName(c.parentId).toLowerCase().includes(taxQueryNormalized),
      )
    : leaves;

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
        storeId ? "" : "Choose the store that stocks this listing",
        taxonomyCategoryId ? "" : "Choose a category leaf",
      ].filter(Boolean),
    },
    {
      id: SECTION_IDS[1],
      label: SECTION_LABELS[1],
      missing: [
        name.trim().length > 2 ? "" : "Product name needs at least 3 characters",
        description.trim().length > 5 ? "" : "Description needs at least 6 characters",
        images.length > 0 ? "" : "Add at least one photo",
        nameTaError ?? "",
        descriptionTaError ?? "",
      ].filter(Boolean),
    },
    {
      id: SECTION_IDS[2],
      label: SECTION_LABELS[2],
      missing: [
        pricePaisa > 0 ? "" : "Enter a selling price above ₹0",
        mrpPaisa >= pricePaisa ? "" : "MRP must be at least the selling price",
        !packType || Number(netQty) > 0 ? "" : "Enter the quantity in the pack",
      ].filter(Boolean),
    },
    {
      id: SECTION_IDS[3],
      label: SECTION_LABELS[3],
      missing: [
        countryOfOrigin.trim() ? "" : "Country of origin is required",
        manufacturerName.trim() || packerName.trim() ? "" : "Add a manufacturer or packer name",
        quantity.trim() !== "" && Number(quantity) >= 0 ? "" : "Enter the stock quantity",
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
    const firstMissing = sections.find((s) => s.missing.length > 0);
    if (firstMissing) {
      setShowErrors(true);
      jumpTo(firstMissing.id);
      toast.error("Not ready to submit", { description: firstMissing.missing[0] });
      return;
    }
    setSubmitting(true);
    try {
      const variantGroupId = variantOf ? sourceProduct?.variantGroupId || variantOf : undefined;
      const created = await createProduct({
        sellerId,
        storeId,
        name: name.trim(),
        description: description.trim(),
        nameTa: nameTa.trim(),
        descriptionTa: descriptionTa.trim(),
        sector,
        category: taxonomyName.trim(),
        taxonomyCategoryId,
        emoji: "",
        imageUrl: images[0] ?? "",
        galleryUrls: images.slice(1),
        unit: derivedUnit || unit,
        pricePaisa,
        mrpPaisa,
        brand: brand.trim(),
        ...(packType ? { packType, netQty: Number(netQty), netUnit: (netUnit || "piece") as NetUnit } : {}),
        ...(variantGroupId ? { variantGroupId, variantLabel: variantLabel.trim() || derivedUnit } : {}),
        attributes: {
          highlights: highlights
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
          ...(ingredients.trim() ? { ingredients: ingredients.trim() } : {}),
          ...(sector === "PHARMA" && saltComposition.trim() ? { saltComposition: saltComposition.trim() } : {}),
          legalMetrology: {
            countryOfOrigin: countryOfOrigin.trim(),
            ...(manufacturerName.trim() ? { manufacturerName: manufacturerName.trim() } : {}),
            ...(manufacturerAddress.trim() ? { manufacturerAddress: manufacturerAddress.trim() } : {}),
            ...(packerName.trim() ? { packerName: packerName.trim() } : {}),
            ...(packerAddress.trim() ? { packerAddress: packerAddress.trim() } : {}),
            ...(shelfLifeDays ? { shelfLifeDays: Number(shelfLifeDays) } : {}),
            ...(storage.trim() ? { storage: storage.trim() } : {}),
            returnPolicy,
          },
        },
        isVeg: sector === "PHARMA" ? false : isVeg,
        isPrescription: sector === "PHARMA" ? isPrescription : false,
        status: "PENDING_REVIEW",
      });
      updateStock(created.productId, Number(quantity), 30);
      toast.success("Product submitted for review");
      router.push("/seller/products");
    } catch (error) {
      toast.error("Could not submit listing", {
        description:
          error instanceof Error && error.message
            ? error.message
            : "The server rejected the listing. Please try again.",
      });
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
          <Card>
            <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Sector</p>
            <p className="mt-1 text-sm">
              {sectorLabel(sector)}
              <span className="ml-2 text-[11px] text-muted-foreground">Fixed by your registration.</span>
            </p>
          </Card>
          <Card onClick={() => setStorePicker(true)} className="cursor-pointer">
            <p className="text-xs font-medium text-muted-foreground">
              Store<span className="ml-0.5 text-brand">*</span>
            </p>
            <p className="mt-1 text-sm font-semibold">
              {stores.find((s) => s.storeId === storeId)?.name ?? "Pick the store that stocks this listing"}
            </p>
            {pickedStore ? (
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {pickedStore.isLive ? "Live" : "Offline"} · platform fee {feePct}%
              </p>
            ) : null}
          </Card>
          <Card onClick={() => setTaxPicker(true)} className="cursor-pointer">
            <p className="text-xs font-medium text-muted-foreground">
              Category<span className="ml-0.5 text-brand">*</span>
            </p>
            <p className="mt-1 text-sm font-semibold">{taxonomyName || "Pick an approved category"}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Leaf only — sets the home rail / drill-in and its mandatory GST ({taxRatePct}%).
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
              <TextField label="Brand" value={brand} onChange={setBrand} placeholder="e.g. Clinique" />
            </div>
            <TextField
              label="Description"
              value={description}
              onChange={setDescription}
              required
              error={showErrors && description.trim().length <= 5 ? "At least 6 characters" : null}
            />
            <div className="md:grid md:grid-cols-2 md:gap-x-4">
              <div>
                <TextField label="Product name (Tamil)" lang="ta" value={nameTa} onChange={setNameTa} placeholder="தமிழில் மட்டும்" />
                {nameTaError ? <p className="text-[11px] text-destructive">{nameTaError}</p> : null}
              </div>
              <div>
                <TextField
                  label="Description (Tamil)"
                  lang="ta"
                  value={descriptionTa}
                  onChange={setDescriptionTa}
                  placeholder="தமிழில் மட்டும்"
                />
                {descriptionTaError ? <p className="text-[11px] text-destructive">{descriptionTaError}</p> : null}
              </div>
            </div>
            <div
              className={cn(
                "rounded-xl border border-dashed p-3",
                showErrors && images.length === 0 ? "border-brand" : "border-border",
              )}
            >
              <ImageUploader images={images} onChange={setImages} />
              {images.length === 0 && (
                <p className="mt-2 text-[11px] text-brand">At least one photo is required before this listing can go live.</p>
              )}
              {images.length === 1 && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Add 1–4 more photos so shoppers can see the product from every side.
                </p>
              )}
            </div>
            {sector !== "PHARMA" && (
              <div className="flex items-center justify-between border-t border-border py-3">
                <span className="text-sm font-medium">Vegetarian</span>
                <Toggle label="Vegetarian" checked={isVeg} onChange={setIsVeg} />
              </div>
            )}
            {sector === "PHARMA" && (
              <div className="flex items-center justify-between border-t border-border py-3 last:border-0">
                <span className="text-sm font-medium">Prescription required</span>
                <Toggle label="Prescription required" checked={isPrescription} onChange={setIsPrescription} />
              </div>
            )}
          </Card>
        </Section>

        <Section
          id={sections[2]!.id}
          index={3}
          title="Pack & price"
          hint="Shoppers pay the selling price; GST is already inside it."
          missing={sections[2]!.missing}
          showErrors={showErrors}
        >
          <Card>
            <p className="mb-2 text-sm font-bold">Pack size</p>
            <p className="mb-3 text-[11px] text-muted-foreground">
              Pick the form, then the amount. This is what shoppers see as “500 g”, “1 kg” or “Pack of 6”.
            </p>
            <div className="flex flex-wrap gap-2">
              <Chip active={packType === ""} onClick={() => { setPackType(""); setNetQty(""); setNetUnit(""); }}>
                No pack size
              </Chip>
              {PACK_TYPES.map((p) => (
                <Chip
                  key={p.value}
                  active={packType === p.value}
                  onClick={() => {
                    setPackType(p.value);
                    const lock = lockedNetUnit(p.value);
                    setNetUnit(lock ?? "piece");
                  }}
                >
                  {p.label}
                </Chip>
              ))}
            </div>
            {packType ? (
              <div className="mt-3 space-y-3">
                <TextField
                  label={packType === "KG" || packType === "G" ? "Weight" : packType === "L" || packType === "ML" ? "Volume" : "Quantity in pack"}
                  type="number"
                  value={netQty}
                  onChange={setNetQty}
                  required
                  placeholder={packType === "G" ? "500" : packType === "ML" ? "30" : "1"}
                  error={
                    showErrors && packType && !(Number(netQty) > 0)
                      ? "Enter the quantity in the pack"
                      : null
                  }
                />
                {locked ? (
                  <div className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm">
                    Net unit: <b>{locked}</b>
                    <span className="ml-2 text-[11px] text-muted-foreground">Fixed by the pack type.</span>
                  </div>
                ) : (
                  <div>
                    <p className="mb-1 text-xs font-medium text-muted-foreground">Each item is a</p>
                    <div className="flex flex-wrap gap-2">
                      {NET_UNITS.slice(0, 4).map((u) => (
                        <Chip key={u.value} active={netUnit === u.value} onClick={() => setNetUnit(u.value)}>
                          {u.label}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )}
                {derivedUnit ? (
                  <p className="text-[12px] font-semibold text-success">Shoppers see: {derivedUnit}</p>
                ) : null}
                <TextField
                  label="Variant label (optional)"
                  value={variantLabel}
                  onChange={setVariantLabel}
                  placeholder={derivedUnit || "e.g. Shade 04"}
                />
              </div>
            ) : null}
          </Card>

          <Card>
            <TextField
              label="Selling price (₹, GST included)"
              type="number"
              value={price}
              onChange={setPrice}
              required
              error={showErrors && pricePaisa <= 0 ? "Enter a price above ₹0" : null}
            />
            <p className="text-[11px] text-muted-foreground">Shoppers pay this final price. GST is included, not added on top.</p>
            <div className="mt-3 flex items-center justify-between border-t border-border py-3">
              <div>
                <p className="text-sm font-medium">Same as selling price</p>
                <p className="text-[11px] text-muted-foreground">Turn off to declare a higher MRP and show a discount.</p>
              </div>
              <Toggle label="Same as selling price" checked={sameAsPrice} onChange={setSameAsPrice} />
            </div>
            {!sameAsPrice && (
              <>
                <TextField label="MRP (₹)" type="number" value={mrp} onChange={setMrp} required />
                {mrpPaisa > 0 && pricePaisa > 0 && mrpPaisa < pricePaisa ? (
                  <p className="text-[11px] text-brand">MRP cannot be lower than the selling price.</p>
                ) : null}
                {discountPct > 0 ? (
                  <p className="text-[12px] font-semibold text-success">
                    Shoppers see ₹{mrpPaisa / 100} struck through, ₹{pricePaisa / 100} and {discountPct}% OFF.
                  </p>
                ) : null}
              </>
            )}
            <div className="mt-3 rounded-xl border border-border bg-muted/40 px-3 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">GST rate (from the category)</p>
              <p className="mt-1 text-sm font-bold">{taxRatePct}%</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">Not selectable — the category leaf sets it.</p>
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
        </Section>

        <Section
          id={sections[3]!.id}
          index={4}
          title="Compliance & stock"
          hint="Legal metrology details the listing must carry, plus the opening stock."
          missing={sections[3]!.missing}
          showErrors={showErrors}
        >
          <Card>
            <p className="mb-2 text-sm font-bold">Compliance profile</p>
            <p className="mb-3 text-[11px] text-muted-foreground">
              Required for Indian e-commerce. Edit only when this product differs from your shop defaults.
            </p>
            <TextField
              label="Country of origin"
              value={countryOfOrigin}
              onChange={setCountryOfOrigin}
              required
              error={showErrors && !countryOfOrigin.trim() ? "Required" : null}
            />
            <div className="md:grid md:grid-cols-2 md:gap-x-4">
              <TextField
                label="Manufacturer name"
                value={manufacturerName}
                onChange={setManufacturerName}
                error={
                  showErrors && !manufacturerName.trim() && !packerName.trim()
                    ? "Manufacturer or packer is required"
                    : null
                }
              />
              <TextField label="Manufacturer address" value={manufacturerAddress} onChange={setManufacturerAddress} />
              <TextField
                label="Packer name"
                value={packerName}
                onChange={setPackerName}
                error={
                  showErrors && !manufacturerName.trim() && !packerName.trim()
                    ? "Manufacturer or packer is required"
                    : null
                }
              />
              <TextField label="Packer address" value={packerAddress} onChange={setPackerAddress} />
              <TextField label="Shelf life (days)" type="number" value={shelfLifeDays} onChange={setShelfLifeDays} />
              <TextField label="Storage instructions" value={storage} onChange={setStorage} />
            </div>
            <Card onClick={() => setReturnPicker(true)} className="mt-1 cursor-pointer border-border shadow-none">
              <p className="text-xs font-medium text-muted-foreground">Return policy</p>
              <p className="mt-1 text-sm font-semibold">
                {RETURN_POLICIES.find((p) => p.value === returnPolicy)?.label ?? "Pick a policy"}
              </p>
            </Card>
            <div className="mt-3 border-t border-border pt-3">
              <p className="mb-1 text-xs font-medium text-muted-foreground">Highlights (one per line)</p>
              <textarea
                value={highlights}
                onChange={(e) => setHighlights(e.target.value)}
                rows={3}
                placeholder={"Dermatologist tested\nFragrance free"}
                className="w-full rounded-lg border border-border px-3 py-2 text-sm"
              />
            </div>
            <div className="mt-3">
              <p className="mb-1 text-xs font-medium text-muted-foreground">Ingredients</p>
              <textarea
                value={ingredients}
                onChange={(e) => setIngredients(e.target.value)}
                rows={2}
                className="w-full rounded-lg border border-border px-3 py-2 text-sm"
              />
            </div>
            {sector === "PHARMA" && (
              <TextField label="Salt composition" value={saltComposition} onChange={setSaltComposition} />
            )}
          </Card>
          <Card>
            <TextField
              label="Stock quantity"
              type="number"
              value={quantity}
              onChange={setQuantity}
              required
              error={showErrors && (quantity.trim() === "" || Number(quantity) < 0) ? "Required" : null}
            />
            <p className="text-[11px] text-muted-foreground">Delivery ETA is platform-owned (30 minutes by default).</p>
          </Card>
          <p className="px-2 text-[11px] text-muted-foreground">
            On submit the listing goes to <b>PENDING_REVIEW</b> — an admin approves it before shoppers see it.
          </p>
        </Section>
      </div>

      <FixedActionBar>
        <div className="hidden flex-1 flex-col justify-center sm:flex">
          <p className="text-[11px] font-semibold">
            {allValid ? "All required fields are filled" : `${totalMissing} required field${totalMissing === 1 ? "" : "s"} left`}
          </p>
          <p className="text-[10px] text-muted-foreground">
            Nothing is saved until you submit.
          </p>
        </div>
        <button
          disabled={submitting}
          onClick={() => void submit()}
          className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40 sm:flex-none sm:px-6"
        >
          {submitting ? "Submitting..." : "Submit for review"}
        </button>
      </FixedActionBar>

      <Sheet open={storePicker} onClose={() => setStorePicker(false)} title="Store">
        {stores.map((s) => (
          <RadioRow
            key={s.storeId}
            label={s.name}
            sub={s.isLive ? "Live" : "Offline"}
            checked={storeId === s.storeId}
            onClick={() => {
              setStoreId(s.storeId);
              setStorePicker(false);
            }}
          />
        ))}
      </Sheet>

      <Sheet open={taxPicker} onClose={() => { setTaxPicker(false); setTaxQuery(""); }} title="Category">
        {leaves.length === 0 ? (
          <p className="px-1 py-3 text-[12px] text-muted-foreground">
            No categories are configured for {sectorLabel(sector)} yet. Ask an admin to add one.
          </p>
        ) : (
          <>
            <div className="mb-2 flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <input
                autoFocus
                value={taxQuery}
                onChange={(e) => setTaxQuery(e.target.value)}
                placeholder="Search categories"
                className="w-full bg-transparent text-sm outline-none"
              />
            </div>
            {filteredLeaves.length === 0 ? (
              <p className="px-1 py-3 text-[12px] text-muted-foreground">
                No categories match “{taxQuery.trim()}”.
              </p>
            ) : (
              filteredLeaves.map((c) => (
                <RadioRow
                  key={c.id}
                  label={c.name}
                  sub={`${taxonomyParentName(c.parentId) || "Top level"} · GST ${c.gstRatePct ?? 5}%`}
                  checked={taxonomyCategoryId === c.id}
                  onClick={() => {
                    setTaxonomyCategoryId(c.id);
                    setTaxonomyName(c.name);
                    setTaxPicker(false);
                    setTaxQuery("");
                  }}
                />
              ))
            )}
          </>
        )}
      </Sheet>

      <Sheet open={returnPicker} onClose={() => setReturnPicker(false)} title="Return policy">
        {RETURN_POLICIES.map((p) => (
          <RadioRow
            key={p.value}
            label={p.label}
            checked={returnPolicy === p.value}
            onClick={() => {
              setReturnPolicy(p.value);
              setReturnPicker(false);
            }}
          />
        ))}
      </Sheet>
    </>
  );
}

function NewProduct() {
  const { sellerId, stores, activeStore, loading } = useSellerScope();
  const sector: Sector = activeStore?.sector ?? "MART";
  const tree = useCategoryTree(sector);
  const leaves = useMemo(() => {
    const parents = new Set(tree.map((c) => c.parentId).filter((id): id is string => Boolean(id)));
    return tree.filter((c) => !parents.has(c.id));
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

  return (
    <ProductFormView
      sellerId={sellerId}
      stores={stores}
      activeStore={activeStore}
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

export default NewProduct;
