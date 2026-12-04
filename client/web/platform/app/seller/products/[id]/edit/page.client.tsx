"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { PageHeader, Card, Sheet, TextField, Toggle, EmptyState, FixedActionBar, TamilSuggestions } from "@/components/sellers/kit";
import { useLiveTamil } from "@/lib/transliterateLive";
import { formatINR, parseRupeesToPaisa } from "@/lib/format";
import { deleteProduct, saveProductImage, setProductStatus, updateProduct, upsertPrice } from "@/lib/api";
import { useProduct } from "@/lib/api/hooks";
import { ImageUploader } from "@/components/patterns/ImageUploader";
import { productGallery } from "@/lib/media/productImages";
import { tamilFieldError } from "@/lib/tamil";
import { sectorLabel } from "@/lib/sector";
import { cn } from "@/lib/utils";
import { NET_UNITS, deriveUnit, packTypeForNetUnit } from "@/lib/productOptions";
import { PackRows, emptyPackRow, type PackRowValue } from "@/components/sellers/PackRows";
import type { NetUnit, PackType, ProductStatus } from "@/data/types";

const STATUS_PILL: Record<ProductStatus, string> = {
  DRAFT: "bg-muted text-muted-foreground",
  PENDING_REVIEW: "bg-warning-soft text-warning",
  ACTIVE: "bg-success-soft text-success",
  CHANGES_REQUESTED: "bg-warning-soft text-warning",
  REJECTED: "bg-brand-soft text-brand",
  DELISTED: "bg-muted text-muted-foreground",
};

function Chip({ active, children, onClick }: { active: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1.5 text-xs font-semibold",
        active ? "border-foreground bg-foreground text-background" : "border-border bg-card text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function EditProduct() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const product = useProduct(id);
  const [name, setName] = useState(product?.name ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [nameTa, setNameTa] = useState(product?.nameTa ?? "");
  // An existing Tamil name is the seller's own wording — keep it until they retype the field.
  const [nameTaEdited, setNameTaEdited] = useState(Boolean(product?.nameTa));
  const liveTamil = useLiveTamil(name);
  useEffect(() => {
    if (!nameTaEdited && liveTamil.text) setNameTa(liveTamil.text);
  }, [liveTamil.text, nameTaEdited]);
  const [descriptionTa, setDescriptionTa] = useState(product?.descriptionTa ?? "");
  // A saved Tamil description is the seller's own wording — keep it until they retype the field.
  const [descriptionTaEdited, setDescriptionTaEdited] = useState(Boolean(product?.descriptionTa));
  const liveDescriptionTamil = useLiveTamil(description);
  useEffect(() => {
    if (!descriptionTaEdited && liveDescriptionTamil.text) setDescriptionTa(liveDescriptionTamil.text);
  }, [liveDescriptionTamil.text, descriptionTaEdited]);
  const nameTaError = tamilFieldError(nameTa, 200);
  const descriptionTaError = tamilFieldError(descriptionTa, 4000);
  const [packRows, setPackRows] = useState<PackRowValue[]>([
    {
      qty: product?.netQty ? String(product.netQty) : "",
      unit: (product?.netUnit ?? "") as NetUnit | "",
      price: product?.pricePaisa ? String(product.pricePaisa / 100) : "",
      mrp: product?.mrpPaisa ? String(product.mrpPaisa / 100) : "",
      sameAsPrice: !product?.mrpPaisa,
      inStock: true,
    },
  ]);
  const [variantLabel, setVariantLabel] = useState(product?.variantLabel ?? "");
  const [isPrescription, setIsPrescription] = useState(product?.isPrescription ?? false);
  const [isVeg, setIsVeg] = useState(product?.isVeg ?? true);
  const [image, setImage] = useState<string | null>(product ? productGallery(product)[0] ?? null : null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  if (!product) {
    return (
      <>
        <PageHeader title="Product" />
        <div className="px-4 pt-4">
          <EmptyState text="This listing may have been deleted by an admin" />
          <Link href="/seller/products" className="block text-center text-sm font-semibold text-info">
            Back to products
          </Link>
        </div>
      </>
    );
  }

  const mainRow = packRows[0] ?? emptyPackRow();
  const pricePaisa = parseRupeesToPaisa(mainRow.price);
  const mrpPaisa = mainRow.sameAsPrice ? pricePaisa : parseRupeesToPaisa(mainRow.mrp);
  const packType = packTypeForNetUnit(mainRow.unit);
  const derivedUnit = deriveUnit(packType, Number(mainRow.qty) || undefined, mainRow.unit);
  const discountPct = mrpPaisa > pricePaisa ? Math.round(((mrpPaisa - pricePaisa) / mrpPaisa) * 100) : 0;
  const saveable =
    pricePaisa > 0 &&
    mrpPaisa >= pricePaisa &&
    name.trim().length >= 3 &&
    (!mainRow.unit || Number(mainRow.qty) > 0) &&
    !nameTaError &&
    !descriptionTaError;

  return (
    <>
      <PageHeader
        title="Edit product"
        sub={product.name}
        right={
          <span className={cn("rounded px-1.5 py-0.5 text-[9px] font-bold uppercase", STATUS_PILL[product.status])}>
            {product.status.replace(/_/g, " ")}
          </span>
        }
      />

      <div className="space-y-3 px-4 pt-3 pb-36">
        {product.status === "REJECTED" ? (
          <Card className="border-brand/30 bg-brand-soft">
            <p className="text-sm font-bold text-brand">This listing was rejected</p>
            <p className="mt-1 text-[12px] text-brand">
              {product.reviewReason?.trim() || "An admin asked for changes. Update the listing and submit it for review again."}
            </p>
          </Card>
        ) : null}
        <Card>
          <p className="mb-2 text-sm font-bold">Product photo</p>
          <p className="mb-3 text-[11px] text-muted-foreground">
            Exactly what shoppers see on the product page, cards and search results.
          </p>
          <ImageUploader image={image} onChange={setImage} />
          {!image && (
            <p className="mt-2 text-[11px] text-brand">This listing has no photo; shoppers will skip it. Upload one.</p>
          )}
        </Card>

        <Card>
          <p className="mb-2 text-sm font-bold">Listing details</p>
          <p className="text-[11px] text-muted-foreground">
            {product.productId} · {sectorLabel(product.sector)} · {product.category}
          </p>
          <TextField label="Name" value={name} onChange={setName} />
          <TamilSuggestions
            value={nameTa}
            candidates={liveTamil.candidates}
            words={liveTamil.words}
            onPick={(v) => {
              setNameTaEdited(true);
              setNameTa(v);
            }}
          />
          <TextField
            label="Name (Tamil)"
            lang="ta"
            value={nameTa}
            onChange={(v) => {
              setNameTaEdited(true);
              setNameTa(v);
            }}
            placeholder="Fills in as you type the English name"
          />
          {nameTaError ? <p className="text-[11px] text-destructive">{nameTaError}</p> : null}
          <TextField label="Description" value={description} onChange={setDescription} />
          <TextField
            label="Description (Tamil)"
            lang="ta"
            value={descriptionTa}
            onChange={(v) => {
              setDescriptionTaEdited(true);
              setDescriptionTa(v);
            }}
            placeholder="Fills in as you type the English description"
          />
          {descriptionTaError ? <p className="text-[11px] text-destructive">{descriptionTaError}</p> : null}
          {product.sector !== "PHARMA" && (
            <div className="flex items-center justify-between border-t border-border py-3">
              <span className="text-sm font-medium">Vegetarian</span>
              <Toggle label="Vegetarian" checked={isVeg} onChange={setIsVeg} />
            </div>
          )}
          {product.sector === "PHARMA" && (
            <div className="flex items-center justify-between border-t border-border py-3">
              <span className="text-sm font-medium">Prescription required</span>
              <Toggle label="Prescription required" checked={isPrescription} onChange={setIsPrescription} />
            </div>
          )}
        </Card>

        <Card>
          <p className="mb-1 text-sm font-bold">Pack &amp; price</p>
          <p className="mb-3 text-[11px] text-muted-foreground">
            Set the selling price, optional MRP, and pack size shoppers see on the product card.
          </p>
          <PackRows
            rows={packRows}
            onChange={setPackRows}
            unitOptions={NET_UNITS.map((u) => u.value)}
            showStock={false}
          />
          {derivedUnit ? (
            <p className="mt-2 text-[12px] font-semibold text-success">Shoppers see: {derivedUnit}</p>
          ) : null}
          {discountPct > 0 ? (
            <p className="mt-1 text-[12px] font-semibold text-success">
              Shoppers see ₹{mrpPaisa / 100} struck through, ₹{pricePaisa / 100} and {discountPct}% OFF.
            </p>
          ) : null}
          <div className="mt-3 rounded-xl border border-border bg-muted/40 px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">GST</p>
            <p className="mt-0.5 text-xs">Rate is set by the platform category master.</p>
          </div>
          <p className="border-t border-border pt-3 text-xs text-muted-foreground">
            New shelf price <b className="text-foreground">{pricePaisa > 0 ? formatINR(pricePaisa) : "—"}</b> · GST included
          </p>
          {pricePaisa <= 0 && <p className="mt-1 text-[11px] text-brand">Enter a price greater than zero.</p>}
        </Card>

      </div>

      <FixedActionBar>
        <button
          onClick={() => setConfirmDelete(true)}
          className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold text-brand"
        >
          <Trash2 className="h-4 w-4" />
          Delete
        </button>
        <button
          disabled={!saveable}
          onClick={() => {
            const attributes = {
              ...(product.attributes ?? {}),
            };
            updateProduct(product.productId, {
              name: name.trim(),
              description: description.trim(),
              nameTa: nameTa.trim(),
              descriptionTa: descriptionTa.trim(),
              ...(packType
                ? { packType, netQty: Number(mainRow.qty), netUnit: (mainRow.unit || "piece") as NetUnit }
                : {}),
              variantLabel: variantLabel.trim() || derivedUnit,
              attributes,
              ...(product.sector !== "PHARMA" ? { isVeg } : {}),
              ...(product.sector === "PHARMA" ? { isPrescription } : {}),
              imageUrl: image ?? "",
            });
            upsertPrice(product.productId, pricePaisa, mrpPaisa);
            if (image) saveProductImage(product.productId, image);
            // A listing sent back with changes returns to review the moment the seller saves, so a
            // corrected CHANGES_REQUESTED draft never sits invisible waiting for a second action.
            if (product.status === "CHANGES_REQUESTED") {
              setProductStatus(product.productId, "PENDING_REVIEW");
              toast.success("Changes saved and resubmitted for review");
            } else {
              toast.success("Listing updated");
            }
          }}
          className="flex-[2] rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
        >
          Save changes
        </button>
      </FixedActionBar>


      <Sheet
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${product.name}?`}
        footer={
          <div className="flex gap-2">
            <button onClick={() => setConfirmDelete(false)} className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold">
              Keep listing
            </button>
            <button
              onClick={() => {
                deleteProduct(product.productId, "Seller removed listing");
                toast.success("Listing deleted");
                router.push("/seller/products");
              }}
              className="flex-1 rounded-xl bg-brand px-4 py-3 text-sm font-semibold text-primary-foreground"
            >
              Delete
            </button>
          </div>
        }
      >
        <p className="pb-2 text-xs text-muted-foreground">
          Shoppers lose this listing immediately. It moves to Trash, where you can restore it for 7 days before it is permanently removed. The action is written to the audit log.
        </p>
      </Sheet>
    </>
  );
}

export default EditProduct;
