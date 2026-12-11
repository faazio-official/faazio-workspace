"use client";
import { useEffect, useState } from "react";
import { ExternalLink, ImageIcon, MapPin, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ComponentHelp } from "@/components/patterns/ComponentHelp";
import { ImagePreviewDialog, type PreviewItem } from "@/components/patterns/ImagePreviewDialog";
import { SectorPill } from "@/components/patterns/Pills";
import { fetchPrivateDocumentUrl } from "@/lib/api";
import { uploadPrivateDocument } from "@/lib/media/kyc";
import { cn } from "@/lib/utils";
import type { SellerVendorRecord } from "@/data/types";

function ShopFact({
  label,
  value,
  mono = false,
}: {
  label: string;
  value?: string | undefined;
  mono?: boolean | undefined;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 text-[14px] leading-5 text-foreground",
          mono && "num",
          !value && "text-muted-foreground",
        )}
      >
        {value || "Not provided"}
      </dd>
    </div>
  );
}

/**
 * One shop of a seller application, at body size: name, address, phone, hours, category, map pin,
 * licence and photos in a labelled grid instead of a run-on meta line. The platform fee is editable
 * inline (the gateway enforces the same floor). Photos and the licence preview in a dialog, and the
 * admin can ask the seller to re-upload either one (the ask shows in their Sell with us screen).
 */
export function SellerShopCard({
  vendor,
  busy,
  onSave,
  isInquiry = false,
  pendingLicenceRequest = false,
  pendingPhotoRequest = false,
  onRequestLicence,
  onRequestPhotos,
  onSaveLicence,
}: {
  vendor: SellerVendorRecord;
  busy: boolean;
  onSave: (pct: number) => Promise<void>;
  isInquiry?: boolean | undefined;
  pendingLicenceRequest?: boolean | undefined;
  pendingPhotoRequest?: boolean | undefined;
  onRequestLicence?: (() => Promise<void>) | undefined;
  onRequestPhotos?: (() => Promise<void>) | undefined;
  /** 0207: correct the shop's FSSAI number + certificate (an admin acts for the seller here). */
  onSaveLicence?:
    | ((licence: { number: string; fileKey: string; assetId: string }) => Promise<void>)
    | undefined;
}) {
  const [fee, setFee] = useState(String(vendor.platformFeePct));
  const [openingLicence, setOpeningLicence] = useState(false);
  const [preview, setPreview] = useState<{ items: PreviewItem[]; index: number } | null>(null);
  useEffect(() => setFee(String(vendor.platformFeePct)), [vendor.platformFeePct]);

  // 0207: the FSSAI number and its certificate are edited here like any other field — the draft is
  // local, and Save sends the pair so the gateway can refuse a number without its document.
  const [licenceNumber, setLicenceNumber] = useState(vendor.fssaiNumber ?? "");
  const [licenceKey, setLicenceKey] = useState(vendor.fssaiCertKey ?? "");
  const [licenceAsset, setLicenceAsset] = useState(vendor.fssaiCertAssetId ?? "");
  const [uploadingLicence, setUploadingLicence] = useState(false);
  useEffect(() => {
    setLicenceNumber(vendor.fssaiNumber ?? "");
    setLicenceKey(vendor.fssaiCertKey ?? "");
    setLicenceAsset(vendor.fssaiCertAssetId ?? "");
  }, [vendor.fssaiNumber, vendor.fssaiCertKey, vendor.fssaiCertAssetId]);

  const canEditLicence = Boolean(onSaveLicence) && vendor.app === "FOOD";
  const licenceNumberOK = /^[0-9]{14}$/.test(licenceNumber.trim());
  const licenceDirty =
    licenceNumber.trim() !== (vendor.fssaiNumber ?? "") || licenceKey !== (vendor.fssaiCertKey ?? "");
  const licenceSaveable =
    canEditLicence && licenceDirty && licenceNumberOK && licenceKey !== "" && !busy && !uploadingLicence;

  const floor = vendor.app === "FOOD" ? 5 : 1;
  const hasPin = typeof vendor.latitude === "number" && typeof vendor.longitude === "number";
  const mapUrl = hasPin
    ? `https://www.google.com/maps/search/?api=1&query=${vendor.latitude},${vendor.longitude}`
    : null;
  const photos = vendor.photoUrls ?? [];
  const photoKeys = vendor.photoKeys ?? [];
  const licence =
    vendor.app === "PHARMA"
      ? {
          label: "Drug licence",
          number: vendor.drugLicenseNumber ?? "",
          assetId: vendor.drugLicenseCertAssetId ?? "",
        }
      : {
          label: vendor.app === "FOOD" ? "FSSAI licence" : "Shop registration certificate",
          number: vendor.fssaiNumber ?? "",
          assetId: vendor.fssaiCertAssetId ?? "",
        };

  const openLicence = async () => {
    if (!licence.assetId) return;
    setOpeningLicence(true);
    try {
      const url = await fetchPrivateDocumentUrl(licence.assetId);
      if (url) setPreview({ items: [{ url, label: `${licence.label} — ${vendor.name}` }], index: 0 });
      else toast.error("This licence has no downloadable file");
    } catch {
      toast.error("Could not open this licence");
    } finally {
      setOpeningLicence(false);
    }
  };

  // 0207: the number and its certificate are saved as one pair — the gateway refuses a number
  // without its document, and a Food shop on an invalid number cannot be left live.
  const saveLicence = async () => {
    if (!onSaveLicence) return;
    try {
      await onSaveLicence({
        number: licenceNumber.trim(),
        fileKey: licenceKey,
        assetId: licenceAsset,
      });
      toast.success("FSSAI licence saved");
    } catch (err) {
      toast.error("Could not save the licence", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const uploadLicence = async (file: File) => {
    setUploadingLicence(true);
    try {
      const uploaded = await uploadPrivateDocument(file);
      setLicenceKey(uploaded.key);
      setLicenceAsset(uploaded.assetId);
      toast.success("Certificate uploaded — Save the licence to apply it");
    } catch (err) {
      toast.error("Could not upload the certificate", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUploadingLicence(false);
    }
  };

  return (
    <div className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-[14px] font-semibold text-foreground">{vendor.name}</h3>
            <SectorPill sector={vendor.app} />
            <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span
                aria-hidden
                className={cn("size-1.5 rounded-full", vendor.isLive ? "bg-success" : "bg-muted-foreground")}
              />
              {vendor.isLive ? "Live" : "Paused"}
            </span>
          </div>
          <p className="num mt-0.5 text-[12px] text-muted-foreground">{vendor.storeId}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-muted-foreground">Platform fee</span>
          <Input
            className="num h-9 w-20"
            value={fee}
            inputMode="numeric"
            aria-label={`Platform fee percent for ${vendor.name}`}
            onChange={(e) => setFee(e.target.value.replace(/\D/g, "").slice(0, 3))}
          />
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              const pct = Number(fee);
              if (!Number.isInteger(pct) || pct < floor || pct > 100) {
                toast.error(`Allowed: ${floor}–100% for ${vendor.app}`);
                return;
              }
              void onSave(pct);
            }}
          >
            Save fee
          </Button>
          <ComponentHelp id="fee-input" label="About the platform fee" />
        </div>
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-3 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-[12px] text-muted-foreground">Shop address</dt>
          <dd className="mt-0.5 flex items-start gap-1.5 text-[14px] leading-5 text-foreground">
            <MapPin className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span>
              {vendor.address || <span className="text-muted-foreground">No shop address stored</span>}
            </span>
          </dd>
        </div>
        <ShopFact label="Shop phone" value={vendor.phone} mono />
        <ShopFact label="Opening hours" value={vendor.hours} />
        <ShopFact
          label="Category"
          value={vendor.sellerCategoryName || vendor.sellerCategoryId}
        />
        <ShopFact
          label="Sub-category"
          value={vendor.sellerSubCategoryName || vendor.sellerSubCategoryId}
        />
        <div className="min-w-0">
          <dt className="text-[12px] text-muted-foreground">Map pin</dt>
          <dd className="mt-0.5 text-[14px] leading-5">
            {mapUrl ? (
              <a
                href={mapUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="num inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {vendor.latitude?.toFixed(5)}, {vendor.longitude?.toFixed(5)}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : (
              <span className="text-muted-foreground">No map pin stored</span>
            )}
          </dd>
        </div>
        <div className="min-w-0 sm:col-span-2">
          <dt className="text-[12px] text-muted-foreground">{licence.label}</dt>
          <dd className="mt-0.5 flex flex-wrap items-center gap-2 text-[14px] leading-5">
            {canEditLicence ? (
              <Input
                className="num h-9 w-44"
                value={licenceNumber}
                inputMode="numeric"
                placeholder="14-digit FSSAI number"
                aria-label={`FSSAI number for ${vendor.name}`}
                onChange={(e) =>
                  setLicenceNumber(e.target.value.replace(/\D/g, "").slice(0, 14))
                }
              />
            ) : (
              <span className="num">
                {licence.number ? (
                  licence.number
                ) : vendor.app === "FOOD" ? (
                  // 0207: a Food shop is gated on this number, so say it is missing instead of
                  // reading as an optional detail the seller simply skipped.
                  <span className="text-destructive">Missing — required</span>
                ) : (
                  <span className="text-muted-foreground">Number not provided</span>
                )}
              </span>
            )}
            {canEditLicence && licenceNumber.trim() !== "" && !licenceNumberOK ? (
              <span className="text-[12px] text-destructive">
                The FSSAI number is 14 digits, digits only
              </span>
            ) : null}
            {!canEditLicence &&
            vendor.app === "FOOD" &&
            licence.number !== "" &&
            !/^[0-9]{14}$/.test(licence.number) ? (
              <span className="text-[12px] text-destructive">
                Not a valid 14-digit FSSAI number, so this shop cannot be live
              </span>
            ) : null}
            {licence.assetId ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || openingLicence}
                onClick={() => void openLicence()}
              >
                Preview
              </Button>
            ) : (
              <span className="text-[12px] text-destructive">No certificate file uploaded</span>
            )}
            {canEditLicence ? (
              <>
                <label className="cursor-pointer text-[12px] font-medium text-primary hover:underline">
                  {licenceKey ? "Replace certificate" : "Upload certificate"}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadLicence(file);
                    }}
                  />
                </label>
                <Button
                  size="sm"
                  disabled={!licenceSaveable}
                  title={
                    licenceKey === ""
                      ? "Upload the FSSAI certificate with the number"
                      : !licenceNumberOK
                        ? "The FSSAI number is 14 digits"
                        : undefined
                  }
                  onClick={() => void saveLicence()}
                >
                  {uploadingLicence ? "Uploading…" : "Save licence"}
                </Button>
              </>
            ) : null}
            {onRequestLicence && !isInquiry ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || pendingLicenceRequest}
                onClick={() => void onRequestLicence()}
              >
                <RefreshCw className="size-3.5" aria-hidden />
                {pendingLicenceRequest ? "Re-upload requested" : "Request re-upload"}
              </Button>
            ) : null}
          </dd>
        </div>
      </dl>

      {photos.length ? (
        <div className="mt-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Shop photos · tap to preview
            </p>
            {onRequestPhotos && !isInquiry ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || pendingPhotoRequest}
                onClick={() => void onRequestPhotos()}
              >
                <ImageIcon className="size-3.5" aria-hidden />
                {pendingPhotoRequest ? "Photos requested" : "Request new photos"}
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-start gap-2">
            {photos.map((url, i) => (
              <button
                key={url}
                type="button"
                title={`Preview shop photo ${i + 1}`}
                onClick={() =>
                  setPreview({
                    items: photos.map((u, n) => ({ url: u, label: `${vendor.name} shop photo ${n + 1}` })),
                    index: i,
                  })
                }
                className="block cursor-zoom-in overflow-hidden rounded-lg border border-border bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {/* Natural aspect: a portrait shop-front capture must not be cropped to a square
                    sliver by object-cover. object-contain shows the whole frame at a bounded height. */}
                <img
                  src={url}
                  alt={`${vendor.name} shop photo ${i + 1}`}
                  loading="lazy"
                  className="h-32 w-auto max-w-[14rem] object-contain"
                />
              </button>
            ))}
          </div>
        </div>
      ) : photoKeys.length ? (
        <div className="mt-3">
          <p className="text-[13px] text-muted-foreground">
            {photoKeys.length} AVIF shop photo{photoKeys.length === 1 ? "" : "s"} stored (preview unavailable)
          </p>
          {onRequestPhotos && !isInquiry ? (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1 px-0"
              disabled={busy || pendingPhotoRequest}
              onClick={() => void onRequestPhotos()}
            >
              <ImageIcon className="size-3.5" aria-hidden />
              {pendingPhotoRequest ? "Photos requested" : "Request new photos"}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="mt-3">
          <p className="text-[13px] text-muted-foreground">No shop photos stored.</p>
          {onRequestPhotos && !isInquiry ? (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1 px-0"
              disabled={busy || pendingPhotoRequest}
              onClick={() => void onRequestPhotos()}
            >
              <ImageIcon className="size-3.5" aria-hidden />
              {pendingPhotoRequest ? "Photos requested" : "Request photos"}
            </Button>
          ) : null}
        </div>
      )}

      <ImagePreviewDialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
        items={preview?.items ?? []}
        index={preview?.index ?? 0}
        loading={openingLicence}
        title={`${vendor.name} files`}
      />
    </div>
  );
}
