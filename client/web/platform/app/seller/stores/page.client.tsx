"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Plus, Store, Upload } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Card, TextField, Toggle, EmptyState, SectorBadge, TamilTextField } from "@/components/sellers/kit";
import { StorePinPicker, type PinValue } from "@/components/sellers/StorePinPicker";
import { updateSellerStore } from "@/lib/api";
import { useSellerStores } from "@/lib/api/hooks";
import { usePortalStore } from "@/lib/api/store";
import { uploadPrivateDocument } from "@/lib/media/kyc";
import { tamilFieldError } from "@/lib/tamil";

type VendorDraft = {
  /** Instant vs Schedule / pre-order availability (0142). */
  instantDelivery: boolean;
  acceptsScheduledOrders: boolean;
  scheduleLeadTimeMinutes: string;
  scheduleSlots: string;
  nameTa: string;
  descTa: string;
  /** FOOD licence (0207): a Food shop cannot be live without the number and its certificate. */
  fssaiNumber: string;
  fssaiFileKey: string;
  fssaiAssetId: string;
  drugLicenseNumber: string;
  drugLicenseFileKey: string;
  drugLicenseAssetId: string;
  /** Active hours (0155) — the two clocks the shop accepts orders in, IST. */
  openTime: string;
  closeTime: string;
};

/** 0211: the three diets a Food shop declares, in the order the customer app shows them. */
const DIETS: { value: string; label: string }[] = [
  { value: "VEG", label: "Pure Veg" },
  { value: "NON_VEG", label: "Non-Veg" },
  { value: "BOTH", label: "Veg & Non-Veg" },
];

function draftFor(store: {
  openTime?: string | undefined;
  closeTime?: string | undefined;
  instantDelivery?: boolean | undefined;
  acceptsScheduledOrders?: boolean | undefined;
  scheduleLeadTimeMinutes?: number | undefined;
  scheduleSlots?: string[] | undefined;
  nameTa?: string | undefined;
  descTa?: string | undefined;
  fssaiNumber?: string | undefined;
  fssaiCertKey?: string | undefined;
  fssaiCertAssetId?: string | undefined;
  drugLicenseNumber?: string | undefined;
  drugLicenseCertKey?: string | undefined;
  drugLicenseCertAssetId?: string | undefined;
}): VendorDraft {
  return {
    openTime: store.openTime ?? "09:00",
    closeTime: store.closeTime ?? "21:00",
    instantDelivery: store.instantDelivery ?? true,
    acceptsScheduledOrders: store.acceptsScheduledOrders ?? false,
    scheduleLeadTimeMinutes: String(store.scheduleLeadTimeMinutes ?? 60),
    scheduleSlots: (store.scheduleSlots ?? []).join(", "),
    nameTa: store.nameTa ?? "",
    descTa: store.descTa ?? "",
    fssaiNumber: store.fssaiNumber ?? "",
    fssaiFileKey: store.fssaiCertKey ?? "",
    fssaiAssetId: store.fssaiCertAssetId ?? "",
    drugLicenseNumber: store.drugLicenseNumber ?? "",
    drugLicenseFileKey: store.drugLicenseCertKey ?? "",
    drugLicenseAssetId: store.drugLicenseCertAssetId ?? "",
  };
}

function SellerStores() {
  const { stores, loading, reload } = useSellerStores();
  const patchSellerStore = usePortalStore((s) => s.patchSellerStore);
  const [drafts, setDrafts] = useState<Record<string, VendorDraft>>({});
  // The live switch has no other guard, so a double tap must not send two PUTs for one shop. The
  // ref is the real gate (it is checked and set in the same tick); the state only disables the UI.
  const inFlight = useRef<Set<string>>(new Set());
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setDrafts((current) => {
      const next = { ...current };
      for (const store of stores) {
        if (!next[store.storeId]) {
          next[store.storeId] = draftFor(store);
        }
      }
      return next;
    });
  }, [stores]);

  const updateDraft = (storeId: string, patch: Partial<VendorDraft>) =>
    setDrafts((d) => (d[storeId] ? { ...d, [storeId]: { ...d[storeId], ...patch } } : d));

  const save = async (
    storeId: string,
    patch: {
      openTime?: string;
      closeTime?: string;
      instantDelivery?: boolean;
      acceptsScheduledOrders?: boolean;
      scheduleLeadTimeMinutes?: number;
      scheduleSlots?: string[];
      nameTa?: string;
      descTa?: string;
      isLive?: boolean;
      isVeg?: boolean;
      /** 0211: the Food shop's declared diet. Saves with isVeg so both reads agree. */
      dietaryMode?: string;
      fssaiNumber?: string;
      fssaiFileKey?: string;
      fssaiAssetId?: string;
      drugLicenseNumber?: string;
      drugLicenseFileKey?: string;
      drugLicenseAssetId?: string;
      latitude?: number;
      longitude?: number;
    },
  ): Promise<boolean> => {
    // Single-flight per shop: one write in the air, so a double tap cannot publish twice.
    if (inFlight.current.has(storeId)) return false;
    inFlight.current.add(storeId);
    setSaving((s) => ({ ...s, [storeId]: true }));
    try {
      await updateSellerStore(storeId, patch);
      toast.success("Vendor saved");
      reload();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the vendor");
      return false;
    } finally {
      inFlight.current.delete(storeId);
      setSaving((s) => {
        const next = { ...s };
        delete next[storeId];
        return next;
      });
    }
  };

  /**
   * "Vendor live in the app": flip the shared store slice first so the chip and every console page
   * follow instantly, then write. A refused write restores the row the gateway last sent.
   */
  const toggleLive = async (store: { storeId: string; isLive: boolean; isOpen: boolean }, live: boolean) => {
    const before = { isLive: store.isLive, isOpen: store.isOpen };
    patchSellerStore(store.storeId, live ? { isLive: true } : { isLive: false, isOpen: false });
    if (await save(store.storeId, { isLive: live })) return;
    patchSellerStore(store.storeId, before);
  };

  async function attachFssaiLicence(storeId: string, file: File) {
    try {
      const uploaded = await uploadPrivateDocument(file);
      updateDraft(storeId, { fssaiFileKey: uploaded.key, fssaiAssetId: uploaded.assetId });
      toast.success("FSSAI certificate uploaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload the certificate");
    }
  }

  // 0207: the number and the certificate go together, and a Food shop on an invalid number stays
  // unpublished until this is saved — so the form checks the 14 digits before it calls the gateway.
  const saveFssaiLicence = async (storeId: string) => {
    const draft = drafts[storeId];
    if (!draft) return;
    if (!/^[0-9]{14}$/.test(draft.fssaiNumber.trim())) {
      toast.error("The FSSAI number is 14 digits, digits only");
      return;
    }
    if (draft.fssaiFileKey === "") {
      toast.error("Upload the FSSAI certificate");
      return;
    }
    await save(storeId, {
      fssaiNumber: draft.fssaiNumber.trim(),
      fssaiFileKey: draft.fssaiFileKey,
      fssaiAssetId: draft.fssaiAssetId,
    });
  };

  async function attachDrugLicence(storeId: string, file: File) {
    try {
      const uploaded = await uploadPrivateDocument(file);
      updateDraft(storeId, {
        drugLicenseFileKey: uploaded.key,
        drugLicenseAssetId: uploaded.assetId,
      });
      toast.success("Drug licence document uploaded");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload the document");
    }
  }

  const saveDrugLicence = async (storeId: string) => {
    const draft = drafts[storeId];
    if (!draft) return;
    if (draft.drugLicenseNumber.trim() === "" && draft.drugLicenseFileKey === "") return;
    if (draft.drugLicenseNumber.trim() === "" || draft.drugLicenseFileKey === "") {
      toast.error("Enter both the licence number and the document before saving");
      return;
    }
    await save(storeId, {
      drugLicenseNumber: draft.drugLicenseNumber.trim(),
      drugLicenseFileKey: draft.drugLicenseFileKey,
      drugLicenseAssetId: draft.drugLicenseAssetId,
    });
  };

  return (
    <>
      <PageHeader
        title="Stores"
        sub="Account"
        right={
          stores.length === 0 ? (
            <Link
              href="/seller/onboarding"
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-foreground px-3 py-2 text-xs font-semibold text-background"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              Create shop
            </Link>
          ) : undefined
        }
      />
      <div className="space-y-3 px-4 pt-3 pb-8">
        {loading && stores.length === 0 ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="h-32 animate-pulse rounded-2xl bg-muted" />
            ))}
          </div>
        ) : stores.length === 0 ? (
          <Card>
            <EmptyState
              icon={<Store className="h-12 w-12" strokeWidth={1.2} />}
              text="No vendor yet — create your shop to start selling. One account owns one vendor."
            />
            <Link
              href="/seller/onboarding"
              className="block rounded-xl bg-foreground py-3 text-center text-sm font-semibold text-background"
            >
              Create your shop
            </Link>
          </Card>
        ) : (
          stores.map((store) => {
            const draft = drafts[store.storeId] ?? draftFor(store);
            return (
              <Card key={store.storeId}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{store.name}</p>
                    {store.nameTa ? (
                      <p lang="ta" className="truncate text-[11px] text-muted-foreground">
                        {store.nameTa}
                      </p>
                    ) : null}
                    <p className="truncate text-[11px] text-muted-foreground">
                      {store.address || "Address not set"}
                      {store.sector === "FOOD" ? ` · ${store.platformFeePct}% platform fee` : ""}
                    </p>
                    {store.sellerSubCategoryName || (store.sellerSubCategoryIds?.length ?? 0) > 0 ? (
                      <p className="truncate text-[11px] text-muted-foreground">
                        Sub-category: {store.sellerSubCategoryName || "—"}
                        {(store.sellerSubCategoryIds?.length ?? 0) > 1
                          ? ` · sells under ${store.sellerSubCategoryIds?.length} sub-categories`
                          : ""}
                      </p>
                    ) : null}
                    {store.latitude === undefined || store.longitude === undefined ? (
                      <p className="mt-1 text-[11px] font-semibold text-destructive">
                        No location pin — this shop cannot be auto-assigned a rider and quotes the
                        base delivery fee. Set it below.
                      </p>
                    ) : null}
                  </div>
                  <span className="shrink-0">
                    <SectorBadge sector={store.sector} />
                  </span>
                </div>
                <div className="mt-3 border-t border-border pt-3">
                  <div className="border-b border-border py-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Vendor live in the app</span>
                      <Toggle
                        label="Vendor live"
                        checked={store.isLive}
                        disabled={
                          saving[store.storeId] === true ||
                          (store.approvalStatus !== "ACTIVE" && !store.isLive)
                        }
                        onChange={(v) => void toggleLive(store, v)}
                      />
                    </div>
                    {store.approvalStatus !== "ACTIVE" && !store.isLive ? (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Locked until Super Admin verifies your store details.
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        {store.isLive
                          ? "On — customers can see this shop and its items."
                          : "Off — this shop is hidden from customers."}
                      </p>
                    )}
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px]">
                      <span
                        className={store.isOpen ? "font-semibold text-success" : "font-semibold text-muted-foreground"}
                      >
                        {store.isOpen ? "Open now" : "Closed now"}
                      </span>
                      <span className="text-muted-foreground">
                        {draft.openTime} – {draft.closeTime} · orders are accepted only in these hours
                      </span>
                    </p>
                  </div>
                  {store.sector === "FOOD" ? (
                    <div className="border-b border-border py-3">
                      <p className="text-sm font-medium">Dietary mode</p>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Customers see this on the restaurant card and can filter Food by it. Changing it
                        here publishes nothing else about the shop.
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {DIETS.map((diet) => {
                          const current = store.dietaryMode ?? (store.isVeg ? "VEG" : "BOTH");
                          const on = current === diet.value;
                          return (
                            <button
                              key={diet.value}
                              type="button"
                              aria-pressed={on}
                              disabled={saving[store.storeId] === true}
                              onClick={() =>
                                void save(store.storeId, {
                                  dietaryMode: diet.value,
                                  // Keep the older `is_veg` flag in step: Pure Veg is the only
                                  // diet that means "vegetarian only" on the older reads.
                                  isVeg: diet.value === "VEG",
                                })
                              }
                              className={`rounded-full border px-3 py-1.5 text-xs font-semibold disabled:opacity-40 ${
                                on
                                  ? "border-foreground bg-foreground text-background"
                                  : "border-border text-muted-foreground"
                              }`}
                            >
                              {diet.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  <div className="pt-2">
                    <div className="flex gap-2">
                      <TextField
                        label="Opens at"
                        value={draft.openTime}
                        placeholder="09:00"
                        onChange={(v) => updateDraft(store.storeId, { openTime: v })}
                      />
                      <TextField
                        label="Closes at"
                        value={draft.closeTime}
                        placeholder="21:00"
                        onChange={(v) => updateDraft(store.storeId, { closeTime: v })}
                      />
                    </div>
                    <TamilTextField
                      label="Tamil shop name (optional)"
                      value={draft.nameTa}
                      placeholder="தமிழில் கடை பெயர்"
                      onChange={(v) => updateDraft(store.storeId, { nameTa: v })}
                    />
                    <TamilTextField
                      label="Tamil description (optional)"
                      value={draft.descTa}
                      placeholder="தமிழில் விவரம்"
                      onChange={(v) => updateDraft(store.storeId, { descTa: v })}
                    />
                    {store.sector === "FOOD" ? (
                      <div className="mt-3 space-y-1 rounded-xl border border-border p-3">
                        <p className="text-[11px] font-semibold">Order availability</p>
                        <div className="flex items-center justify-between border-b border-border py-2">
                          <span className="text-sm">Instant delivery</span>
                          <Toggle
                            label="Instant delivery"
                            checked={draft.instantDelivery}
                            onChange={(v) =>
                              updateDraft(store.storeId, { instantDelivery: v })
                            }
                          />
                        </div>
                        <div className="flex items-center justify-between py-2">
                          <span className="text-sm">Accept scheduled / pre-orders</span>
                          <Toggle
                            label="Scheduled orders"
                            checked={draft.acceptsScheduledOrders}
                            onChange={(v) =>
                              updateDraft(store.storeId, { acceptsScheduledOrders: v })
                            }
                          />
                        </div>
                        {draft.acceptsScheduledOrders ? (
                          <>
                            <TextField
                              label="Minimum notice (minutes)"
                              value={draft.scheduleLeadTimeMinutes}
                              onChange={(v) =>
                                updateDraft(store.storeId, { scheduleLeadTimeMinutes: v })
                              }
                            />
                            <TextField
                              label="Time slots (comma separated, HH:MM)"
                              value={draft.scheduleSlots}
                              placeholder="12:00, 12:30, 13:00"
                              onChange={(v) =>
                                updateDraft(store.storeId, { scheduleSlots: v })
                              }
                            />
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <button
                    onClick={() => {
                      const nameTaError = tamilFieldError(draft.nameTa, 160, "Tamil shop name");
                      if (nameTaError) {
                        toast.error(nameTaError);
                        return;
                      }
                      const descTaError = tamilFieldError(draft.descTa, 2000, "Tamil description");
                      if (descTaError) {
                        toast.error(descTaError);
                        return;
                      }
                      const clock = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
                      if (!clock.test(draft.openTime) || !clock.test(draft.closeTime)) {
                        toast.error("Opening and closing times must be HH:MM (24-hour)");
                        return;
                      }
                      if (draft.openTime === draft.closeTime) {
                        toast.error("Opening and closing times must differ");
                        return;
                      }
                      void save(store.storeId, {
                        openTime: draft.openTime,
                        closeTime: draft.closeTime,
                        nameTa: draft.nameTa.trim(),
                        descTa: draft.descTa.trim(),
                        ...(store.sector === "FOOD"
                          ? {
                              instantDelivery: draft.instantDelivery,
                              acceptsScheduledOrders: draft.acceptsScheduledOrders,
                              scheduleLeadTimeMinutes:
                                Number(draft.scheduleLeadTimeMinutes) || 0,
                              scheduleSlots: draft.scheduleSlots
                                .split(",")
                                .map((s) => s.trim())
                                .filter(Boolean),
                            }
                          : {}),
                      });
                    }}
                    className="w-full rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background"
                  >
                    Save profile
                  </button>
                </div>
                <div className="mt-3 border-t border-border pt-3">
                  <StorePinPicker
                    value={
                      store.latitude !== undefined && store.longitude !== undefined
                        ? { latitude: store.latitude, longitude: store.longitude }
                        : {}
                    }
                    onChange={(next: PinValue) => {
                      if (next.latitude === undefined || next.longitude === undefined) return;
                      void save(store.storeId, {
                        latitude: next.latitude,
                        longitude: next.longitude,
                      });
                    }}
                    hint="Riders navigate to this point. Update it if the shop moves."
                    allowClear={false}
                  />
                </div>
                {store.sector === "PHARMA" && (
                  <div className="mt-3 border-t border-border pt-3">
                    <p className="text-sm font-bold">Drug licence</p>
                    <p className="mb-1 text-[10px] text-muted-foreground">
                      Pharmacy shops can add or update their drug-selling licence here.
                    </p>
                    <TextField
                      label="Drug licence number"
                      value={draft.drugLicenseNumber}
                      onChange={(v) => updateDraft(store.storeId, { drugLicenseNumber: v.toUpperCase() })}
                    />
                    <label className="block py-2">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground">
                        Licence document
                      </span>
                      <span className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card px-3 py-4 text-xs font-semibold text-muted-foreground">
                        <Upload className="h-4 w-4" />
                        {draft.drugLicenseFileKey
                          ? "Document uploaded ✓"
                          : "Tap to upload (JPG / PNG / WEBP)"}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void attachDrugLicence(store.storeId, file);
                        }}
                      />
                    </label>
                    <button
                      disabled={!draft.drugLicenseNumber.trim() && !draft.drugLicenseFileKey}
                      onClick={() => void saveDrugLicence(store.storeId)}
                      className="w-full rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
                    >
                      Save licence
                    </button>
                  </div>
                )}
                {store.sector === "FOOD" && (
                  <div className="mt-3 border-t border-border pt-3">
                    <p className="text-sm font-bold">FSSAI licence</p>
                    <p className="mb-1 text-[10px] text-muted-foreground">
                      Required: a Food shop cannot be live without a valid 14-digit FSSAI number and
                      its certificate. The number is checked again when Super Admin publishes it.
                    </p>
                    {/^[0-9]{14}$/.test(draft.fssaiNumber.trim()) ? null : (
                      <p className="mb-1 text-[11px] font-semibold text-destructive">
                        No valid 14-digit FSSAI number on this shop, so it cannot be published.
                      </p>
                    )}
                    <TextField
                      label="FSSAI number"
                      value={draft.fssaiNumber}
                      placeholder="14 digits"
                      onChange={(v) =>
                        updateDraft(store.storeId, {
                          fssaiNumber: v.replace(/\D/g, "").slice(0, 14),
                        })
                      }
                    />
                    <label className="block py-2">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground">
                        FSSAI certificate
                      </span>
                      <span className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card px-3 py-4 text-xs font-semibold text-muted-foreground">
                        <Upload className="h-4 w-4" />
                        {draft.fssaiFileKey
                          ? "Certificate uploaded ✓"
                          : "Tap to upload (JPG / PNG / WEBP)"}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void attachFssaiLicence(store.storeId, file);
                        }}
                      />
                    </label>
                    <button
                      disabled={!draft.fssaiNumber.trim() && !draft.fssaiFileKey}
                      onClick={() => void saveFssaiLicence(store.storeId)}
                      className="w-full rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background disabled:opacity-40"
                    >
                      Save licence
                    </button>
                  </div>
                )}
              </Card>
            );
          })
        )}
      </div>
    </>
  );
}

export default SellerStores;