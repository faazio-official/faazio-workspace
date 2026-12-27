"use client";
// The Super Admin's full edit of ONE shop on a seller account.
//
// The seller page used to review a shop read-only and kept its category binding, verdict and
// per-shop correction in a separate "Shops and Mart category" table. This dialog folds every
// editable field of that shop into the shop's own card: the profile (`PUT /seller/stores/{id}` —
// name, phone, selling hours, address, map pin and the Food diet) and the taxonomy binding + licence
// (`PATCH /sellers/{id}/stores/{storeId}`).
//
// Omitted fields keep the stored value on both writes, so the save only sends what actually
// changed and never invents a value: nothing is optimistic, a refusal is surfaced as the gateway
// wrote it, and a landed write re-reads the seller so the card cannot show a stale row.
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError } from "@/lib/api/http";
import { useCategoryTree } from "@/lib/api/hooks";
import { updateSellerStore, updateSellerStoreApplication } from "@/lib/api";
import { uploadPrivateDocument } from "@/lib/media/kyc";
import { licenceDocType, licenceLabel } from "@/lib/sellerLicence";
import { cn } from "@/lib/utils";
import type { SellerVendorRecord } from "@/data/types";

/** A Food shop's FSSAI licence is 14 digits (0207); the gateway refuses anything else. */
const FSSAI_RE = /^[0-9]{14}$/;
/** The IST selling window: a 24-hour HH:MM clock, the same shape the gateway validates. */
const CLOCK_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** 0211: the three diets a Food shop declares, in the order the customer app shows them. */
const DIETS: { value: string; label: string }[] = [
  { value: "VEG", label: "Pure Veg" },
  { value: "NON_VEG", label: "Non-Veg" },
  { value: "BOTH", label: "Veg & Non-Veg" },
];

function refusal(err: unknown, fallback: string): string {
  if (err instanceof ApiError || err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

export function ShopEditDialog({
  sellerId,
  vendor,
  onClose,
  onSaved,
}: {
  sellerId: string;
  vendor: SellerVendorRecord;
  onClose: () => void;
  /** Re-read the seller after a write actually landed. */
  onSaved: () => void | Promise<void>;
}) {
  const storedName = (vendor.name ?? "").trim();
  const storedPhone = (vendor.phone ?? "").trim();
  const storedAddress = (vendor.address ?? "").trim();
  const storedOpen = (vendor.openTime ?? "").trim();
  const storedClose = (vendor.closeTime ?? "").trim();
  const storedDiet = (vendor.dietaryMode ?? "BOTH").toUpperCase();
  const storedRoot = vendor.sellerCategoryId ?? "";
  const storedSub = vendor.sellerSubCategoryId ?? "";

  // One licence pair per brand: FOOD FSSAI, a MART shop's registration certificate (kept in the
  // same pair, 0068) and a PHARMA drug licence in its own.
  const docType = licenceDocType(vendor.app);
  const drug = docType === "DRUG_LICENSE";
  const licenceName = licenceLabel(docType);
  const storedLicenceNumber = ((drug ? vendor.drugLicenseNumber : vendor.fssaiNumber) ?? "").trim();
  const storedCertKey = (drug ? vendor.drugLicenseCertKey : vendor.fssaiCertKey) ?? "";
  const storedCertAsset = (drug ? vendor.drugLicenseCertAssetId : vendor.fssaiCertAssetId) ?? "";

  const [name, setName] = useState(vendor.name ?? "");
  const [phone, setPhone] = useState(vendor.phone ?? "");
  const [openTime, setOpenTime] = useState(vendor.openTime ?? "");
  const [closeTime, setCloseTime] = useState(vendor.closeTime ?? "");
  const [address, setAddress] = useState(vendor.address ?? "");
  const [lat, setLat] = useState(vendor.latitude === undefined ? "" : String(vendor.latitude));
  const [lng, setLng] = useState(vendor.longitude === undefined ? "" : String(vendor.longitude));
  const [diet, setDiet] = useState(storedDiet);
  const [licenceNumber, setLicenceNumber] = useState(storedLicenceNumber);
  const [cert, setCert] = useState({ key: storedCertKey, assetId: storedCertAsset });
  const [uploading, setUploading] = useState(false);
  const [rootId, setRootId] = useState(storedRoot);
  const [subId, setSubId] = useState(storedSub);
  const [busy, setBusy] = useState(false);

  // The whole active tree, not the top-level list: `top_level=true` returns the roots alone, which
  // is what once left the sub-category picker empty.
  const categories = useCategoryTree(vendor.app);
  const roots = useMemo(() => categories.filter((c) => !c.parentId && c.isActive), [categories]);
  const subs = useMemo(
    () => categories.filter((c) => c.isActive && c.parentId && c.parentId === rootId),
    [categories, rootId],
  );

  async function uploadCert(file: File) {
    setUploading(true);
    try {
      const uploaded = await uploadPrivateDocument(file);
      setCert({ key: uploaded.key, assetId: uploaded.assetId });
      toast.success(`${licenceName} uploaded — Save the shop to apply it`);
    } catch (err) {
      toast.error("Could not upload the certificate", { description: refusal(err, "") });
    } finally {
      setUploading(false);
    }
  }

  async function save() {
    const nextName = name.trim();
    if (!nextName) {
      toast.error("Enter the shop name");
      return;
    }
    // A stored phone is left exactly as it was filed; a changed one must be the 10 digits the app
    // collects.
    const nextPhone = phone.trim();
    if (nextPhone !== storedPhone && !/^[0-9]{10}$/.test(nextPhone)) {
      toast.error("The shop phone is 10 digits");
      return;
    }
    const nextAddress = address.trim();
    if (nextAddress !== storedAddress && !nextAddress) {
      toast.error("Enter the shop address");
      return;
    }
    const nextOpen = openTime.trim();
    const nextClose = closeTime.trim();
    const windowChanged = nextOpen !== storedOpen || nextClose !== storedClose;
    if (windowChanged) {
      if (!CLOCK_RE.test(nextOpen) || !CLOCK_RE.test(nextClose)) {
        toast.error("Opening and closing times must be HH:MM (24-hour)");
        return;
      }
      if (nextOpen === nextClose) {
        toast.error("Opening and closing times must differ");
        return;
      }
    }
    const latNum = lat.trim() === "" ? undefined : Number(lat);
    const lngNum = lng.trim() === "" ? undefined : Number(lng);
    if ((latNum === undefined) !== (lngNum === undefined)) {
      toast.error("Enter both latitude and longitude, or leave both empty");
      return;
    }
    if (latNum !== undefined && (!Number.isFinite(latNum) || latNum < -90 || latNum > 90)) {
      toast.error("Latitude must be a number between -90 and 90");
      return;
    }
    if (lngNum !== undefined && (!Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180)) {
      toast.error("Longitude must be a number between -180 and 180");
      return;
    }
    // A pin is moved, never cleared: the gateway keeps the stored pin when neither coordinate is
    // sent, so an empty pair means "leave it as it is".
    const pinChanged =
      latNum !== undefined &&
      lngNum !== undefined &&
      (latNum !== vendor.latitude || lngNum !== vendor.longitude);
    const dietChanged = vendor.app === "FOOD" && diet !== storedDiet;

    const nextLicence = licenceNumber.trim();
    const licenceChanged =
      nextLicence !== storedLicenceNumber ||
      cert.key !== storedCertKey ||
      cert.assetId !== storedCertAsset;
    if (licenceChanged) {
      if (!nextLicence) {
        toast.error(`Enter the ${licenceName.toLowerCase()} number`);
        return;
      }
      if (docType === "FSSAI" && !FSSAI_RE.test(nextLicence)) {
        toast.error("The FSSAI number is 14 digits");
        return;
      }
      if (!cert.key || !cert.assetId) {
        toast.error(`Upload the ${licenceName.toLowerCase()} with the number`);
        return;
      }
    }

    const categoryChanged = rootId !== storedRoot || subId !== storedSub;
    if (categoryChanged) {
      if (!rootId) {
        toast.error("Pick the shop's root category");
        return;
      }
      if (!subId) {
        toast.error("Pick a sub-category of that root");
        return;
      }
    }

    // At most two writes: the profile through `PUT /seller/stores/{id}` and the binding + licence
    // through `PATCH /sellers/{id}/stores/{storeId}`. Untouched fields are simply not sent.
    const profile: Parameters<typeof updateSellerStore>[1] = {};
    if (nextName !== storedName) profile.name = nextName;
    if (nextPhone !== storedPhone) profile.phone = nextPhone;
    if (nextAddress !== storedAddress) profile.address = nextAddress;
    if (windowChanged) {
      profile.openTime = nextOpen;
      profile.closeTime = nextClose;
    }
    if (pinChanged && latNum !== undefined && lngNum !== undefined) {
      profile.latitude = latNum;
      profile.longitude = lngNum;
    }
    if (dietChanged) {
      profile.dietaryMode = diet;
      // Keep the older Pure-Veg flag in step with the declared diet (0211).
      profile.isVeg = diet === "VEG";
    }

    const application: Parameters<typeof updateSellerStoreApplication>[2] = {};
    if (categoryChanged) {
      application.sellerCategoryId = rootId;
      application.sellerSubCategoryId = subId;
    }
    if (licenceChanged) {
      if (drug) {
        application.drugLicenseNumber = nextLicence;
        application.drugLicenseFileKey = cert.key;
        application.drugLicenseAssetId = cert.assetId;
      } else {
        application.fssaiNumber = nextLicence;
        application.fssaiFileKey = cert.key;
        application.fssaiAssetId = cert.assetId;
      }
    }

    const hasProfile = Object.keys(profile).length > 0;
    const hasApplication = Object.keys(application).length > 0;
    if (!hasProfile && !hasApplication) {
      toast.info("Nothing changed on this shop");
      onClose();
      return;
    }

    setBusy(true);
    let landed = false;
    try {
      if (hasProfile) {
        await updateSellerStore(vendor.storeId, profile);
        landed = true;
      }
      if (hasApplication) {
        await updateSellerStoreApplication(sellerId, vendor.storeId, application);
        landed = true;
      }
      toast.success("Shop saved", { description: vendor.name });
      await onSaved();
      onClose();
    } catch (err) {
      toast.error("Could not save the shop", { description: refusal(err, "") });
      // A profile write that already landed is stored: re-read so the card shows it even though
      // the write after it was refused.
      if (landed) await onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit shop</DialogTitle>
          <DialogDescription>
            {vendor.name} · {vendor.app}. A superadmin can correct any field of this shop — its
            profile, the category it is bound to, its licence and its Food diet. Fields left
            untouched keep their stored value.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Shop name">
              <Input
                aria-label={`Shop name for ${vendor.name}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Shop phone">
              <Input
                className="num"
                inputMode="numeric"
                maxLength={10}
                aria-label={`Shop phone for ${vendor.name}`}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
              />
            </Field>
            <Field label="Opens at (HH:MM, IST)">
              <Input
                className="num"
                placeholder="09:00"
                value={openTime}
                onChange={(e) => setOpenTime(e.target.value)}
              />
            </Field>
            <Field label="Closes at (HH:MM, IST)">
              <Input
                className="num"
                placeholder="21:00"
                value={closeTime}
                onChange={(e) => setCloseTime(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Shop address">
            <Textarea
              rows={2}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Latitude" hint="Both coordinates or neither — an empty pair keeps the stored pin.">
              <Input
                className="num"
                inputMode="decimal"
                placeholder="10.925400"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </Field>
            <Field label="Longitude">
              <Input
                className="num"
                inputMode="decimal"
                placeholder="79.838000"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
              />
            </Field>
          </div>

          {vendor.app === "FOOD" ? (
            <div>
              <p className="mb-1.5 text-[12px] text-muted-foreground">
                Food diet — the badge the customer app shows on the restaurant card (0211)
              </p>
              <div className="flex flex-wrap gap-2">
                {DIETS.map((option) => {
                  const on = diet === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={on}
                      disabled={busy}
                      onClick={() => setDiet(option.value)}
                      className={cn(
                        "rounded-full border px-3 py-1.5 text-xs font-semibold disabled:opacity-40",
                        on
                          ? "border-foreground bg-foreground text-background"
                          : "border-border text-muted-foreground",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="space-y-3 rounded-md border border-border p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Category binding
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Root category">
                <Select
                  value={rootId}
                  onValueChange={(v) => {
                    setRootId(v);
                    setSubId("");
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Pick a root category" />
                  </SelectTrigger>
                  <SelectContent>
                    {roots.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Sub-category">
                <Select value={subId} onValueChange={setSubId} disabled={!rootId}>
                  <SelectTrigger>
                    <SelectValue placeholder={rootId ? "Pick a sub-category" : "Pick a root first"} />
                  </SelectTrigger>
                  <SelectContent>
                    {subs.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            {rootId && subs.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">
                This category has no sub-categories yet. Add them under Super Admin › Categories
                first.
              </p>
            ) : null}
            {vendor.app !== "MART" ? (
              <p className="text-[12px] text-muted-foreground">
                The hard Mart binding applies to MART shops only. This shop is {vendor.app}.
              </p>
            ) : null}
          </div>

          <div className="space-y-3 rounded-md border border-border p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {licenceName}
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label={`${licenceName} number`}>
                <Input
                  className="num h-9 w-56"
                  inputMode={docType === "FSSAI" ? "numeric" : "text"}
                  maxLength={docType === "FSSAI" ? 14 : 40}
                  aria-label={`${licenceName} number for ${vendor.name}`}
                  value={licenceNumber}
                  onChange={(e) =>
                    setLicenceNumber(
                      docType === "FSSAI"
                        ? e.target.value.replace(/\D/g, "").slice(0, 14)
                        : e.target.value.toUpperCase(),
                    )
                  }
                />
              </Field>
              <Button asChild size="sm" variant="outline">
                <label>
                  {uploading
                    ? "Uploading…"
                    : cert.key
                      ? "Replace certificate"
                      : "Upload certificate"}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    disabled={uploading || busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadCert(file);
                      e.target.value = "";
                    }}
                  />
                </label>
              </Button>
              <span className="text-[12px] text-muted-foreground">
                {cert.key ? "Certificate on file" : "No certificate uploaded"}
              </span>
            </div>
            <p className="text-[12px] text-muted-foreground">
              The gateway saves the number and its certificate as one pair, so a corrected number
              needs the certificate it belongs to. A FOOD shop cannot be live without a 14-digit
              FSSAI number; a Mart registration certificate and a drug licence carry the
              state&apos;s own shape.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy || uploading}>
            {busy ? "Saving…" : "Save shop"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div>
      <p className="mb-1 text-[12px] text-muted-foreground">{label}</p>
      {children}
      {hint ? <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
