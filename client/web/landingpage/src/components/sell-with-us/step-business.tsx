import { useEffect, useMemo, useState } from "react";
import { HiOutlineArrowPath, HiOutlineChevronDown, HiOutlineXMark } from "react-icons/hi2";
import { MapLocationPicker, type PickedLocation } from "./map-location-picker";
import { ShopPhotosField } from "./shop-photos-field";
import { fetchCategories, type Category } from "@/lib/gateway-client";
import {
  DIET_OPTIONS,
  shopLeaves,
  validateBusiness,
  withShopLeaves,
  type BusinessDraft,
  type ShopApp,
  type ShopDiet,
  type VendorDraft,
} from "@/lib/seller-registration";
import type { ShopArea } from "@/lib/seller-geo";
import type { RowsState } from "./seller-registration";

const CENTRE = { lat: 10.9254, lng: 79.838 };

const APPS: { value: ShopApp; label: string }[] = [
  { value: "MART", label: "FA MART" },
  { value: "FOOD", label: "Food" },
  { value: "PHARMA", label: "Pharma" },
];

interface ListState<T> {
  status: "idle" | "loading" | "ready" | "error";
  rows: T[];
  error: string;
}

const idle = <T,>(): ListState<T> => ({ status: "loading", rows: [], error: "" });

export function StepBusiness({
  business,
  onBusinessChange,
  vendor,
  onVendorChange,
  geo,
  onRetryGeo,
  area,
  areaCodes,
  onAreaChange,
  onNext,
}: {
  business: BusinessDraft;
  onBusinessChange: (patch: Partial<BusinessDraft>) => void;
  vendor: VendorDraft;
  onVendorChange: (patch: Partial<VendorDraft>) => void;
  geo: RowsState;
  onRetryGeo: () => void;
  area: ShopArea | null;
  areaCodes: { stateCode: string; districtCode: string };
  onAreaChange: (patch: { stateCode?: string; districtCode?: string }) => void;
  onNext: () => void;
}) {
  const [error, setError] = useState("");
  const [categories, setCategories] = useState<ListState<Category>>(idle);
  const [subCategories, setSubCategories] = useState<ListState<Category>>(idle);
  const [categoryReload, setCategoryReload] = useState(0);
  const [subCategoryReload, setSubCategoryReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setCategories({ status: "loading", rows: [], error: "" });
    fetchCategories(vendor.app, undefined, controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) return;
        const live = rows.filter((row) => row.isActive && !row.parentId);
        setCategories({ status: "ready", rows: live, error: "" });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setCategories({
          status: "error",
          rows: [],
          error: err instanceof Error && err.message ? err.message : "The category list could not be loaded.",
        });
      });
    return () => controller.abort();
  }, [vendor.app, categoryReload]);

  useEffect(() => {
    const controller = new AbortController();
    if (!vendor.categoryId) {
      setSubCategories({ status: "idle", rows: [], error: "" });
      return () => controller.abort();
    }
    setSubCategories({ status: "loading", rows: [], error: "" });
    fetchCategories(vendor.app, vendor.categoryId, controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) return;
        setSubCategories({
          status: "ready",
          rows: rows.filter((row) => row.isActive),
          error: "",
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setSubCategories({
          status: "error",
          rows: [],
          error:
            err instanceof Error && err.message ? err.message : "The subcategory list could not be loaded.",
        });
      });
    return () => controller.abort();
  }, [vendor.app, vendor.categoryId, subCategoryReload]);

  function next() {
    const problem = validateBusiness(business, vendor);
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    onNext();
  }

  // 0211: a shop may sell under several leaves of the one root it registered for. The picker keeps
  // its own open/query state; the picked ids live on the draft (`subCategoryIds`), with
  // `subCategoryId` mirroring the first one so the gateway's single-field read still holds.
  const [leafOpen, setLeafOpen] = useState(false);
  const [leafQuery, setLeafQuery] = useState("");
  const pickedLeaves = shopLeaves(vendor);
  const leafRows = useMemo(() => {
    const query = leafQuery.trim().toLowerCase();
    const rows = subCategories.rows;
    return query ? rows.filter((row) => row.name.toLowerCase().includes(query)) : rows;
  }, [subCategories.rows, leafQuery]);
  const allPicked = subCategories.rows.length > 0 && pickedLeaves.length === subCategories.rows.length;
  const rootName = categories.rows.find((row) => row.id === vendor.categoryId)?.name ?? "category";

  function toggleLeaf(id: string, on: boolean) {
    const next = on
      ? [...pickedLeaves, id]
      : pickedLeaves.filter((leaf) => leaf !== id);
    onVendorChange(withShopLeaves({ subCategoryIds: next }));
    setError("");
  }

  function toggleAll(on: boolean) {
    onVendorChange(withShopLeaves({ subCategoryIds: on ? subCategories.rows.map((row) => row.id) : [] }));
    setError("");
  }

  function applyLocation(place: PickedLocation) {
    if (place.latitude == null || place.longitude == null || !place.address.trim()) return;
    onVendorChange({
      latitude: place.latitude,
      longitude: place.longitude,
      address: place.address,
      stateName: place.stateName,
      districtName: place.districtName,
    });
    setError("");
  }

  function updateApp(app: ShopApp) {
    onVendorChange({
      app,
      categoryId: "",
      subCategoryId: "",
      subCategoryIds: [],
      licenceNumber: "",
      licenceDocument: null,
    });
    setError("");
  }

  const pinned = vendor.latitude != null && vendor.longitude != null;
  const pickedLocation: PickedLocation | null = pinned
    ? {
        latitude: vendor.latitude as number,
        longitude: vendor.longitude as number,
        address: vendor.address,
        stateName: vendor.stateName,
        districtName: vendor.districtName,
        districtPlaceId: "",
      }
    : null;
  const districtOptions = geo.districts.filter(
    (row) => !areaCodes.stateCode || row.stateCode === areaCodes.stateCode,
  );
  const categoryPlaceholder =
    categories.status === "error"
      ? "Category list unavailable"
      : categories.status === "loading"
        ? "Loading categories…"
        : categories.rows.length === 0
          ? "No categories published yet"
          : "Choose a category";
  const subCategoryPlaceholder =
    !vendor.categoryId
      ? "Pick a category first"
      : subCategories.status === "error"
        ? "Sub-category list unavailable"
        : subCategories.status === "loading"
          ? "Loading sub-categories…"
          : subCategories.rows.length === 0
            ? `No sub-categories under this ${vendor.app === "FOOD" ? "restaurant type" : "category"}`
            : "Choose a sub-category";

  return (
    <form
      className="sell-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      <div className="sell-form-section">
        <h2 className="sell-form-title">Business details</h2>
        <div className="sell-form-grid">
          <div className="field">
            <label htmlFor="sell-owner-name">Owner name</label>
            <input
              id="sell-owner-name"
              type="text"
              autoComplete="name"
              value={business.ownerName}
              onChange={(event) => {
                onBusinessChange({ ownerName: event.target.value });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-owner-phone">Owner number</label>
            <input
              id="sell-owner-phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              maxLength={10}
              value={business.contactPhone.replace(/\D/g, "").slice(0, 10)}
              onChange={(event) => {
                onBusinessChange({
                  contactPhone: event.target.value.replace(/\D/g, "").slice(0, 10),
                });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-shop-name">Shop name</label>
            <input
              id="sell-shop-name"
              type="text"
              autoComplete="organization"
              value={vendor.name}
              onChange={(event) => {
                onVendorChange({ name: event.target.value });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-shop-phone">Shop number</label>
            <input
              id="sell-shop-phone"
              type="tel"
              inputMode="numeric"
              maxLength={10}
              disabled={vendor.sameAsOwnerPhone}
              value={vendor.phone.replace(/\D/g, "").slice(0, 10)}
              onChange={(event) => {
                onVendorChange({ phone: event.target.value.replace(/\D/g, "").slice(0, 10) });
                setError("");
              }}
            />
            <label className="sell-check" htmlFor="sell-shop-phone-same">
              <input
                id="sell-shop-phone-same"
                type="checkbox"
                checked={vendor.sameAsOwnerPhone}
                onChange={(event) => {
                  onVendorChange(
                    event.target.checked
                      ? { sameAsOwnerPhone: true, phone: business.contactPhone }
                      : { sameAsOwnerPhone: false },
                  );
                  setError("");
                }}
              />
              <span>Same as owner number</span>
            </label>
          </div>
          <div className="field">
            <label htmlFor="sell-owner-email">Contact email</label>
            <input
              id="sell-owner-email"
              type="email"
              autoComplete="email"
              value={business.contactEmail}
              onChange={(event) => {
                onBusinessChange({ contactEmail: event.target.value });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-shop-address">Shop address</label>
            <input
              id="sell-shop-address"
              type="text"
              readOnly
              value={vendor.address}
              placeholder="Filled by the map pin below"
            />
            <span className="field-hint">Read-only — drag the pin below to set the shop address.</span>
          </div>
        </div>
      </div>

      <div className="sell-form-section">
        <h2 className="sell-form-title">Shop location</h2>
        <div className="sell-map-card">
          <MapLocationPicker centre={CENTRE} value={pickedLocation} onChange={applyLocation} />

          <div className="sell-area" aria-live="polite">
            {area ? (
              <p className="sell-area-value">
                Serviceable area: <strong>{area.stateName}</strong> · <strong>{area.districtName}</strong>
              </p>
            ) : !pinned ? (
              <p className="sell-area-hint">
                Pin the shop and Faazio matches it to a live state and district automatically.
              </p>
            ) : geo.status === "error" ? (
              <div className="sell-area-fallback">
                <p className="field-error" role="alert">
                  {geo.error || "The state and district lists could not be loaded."}
                </p>
                <button type="button" className="field-retry" onClick={onRetryGeo}>
                  <HiOutlineArrowPath aria-hidden="true" />
                  Retry lists
                </button>
              </div>
            ) : (
              <div className="sell-area-fallback">
                <p className="field-error" role="alert">
                  This pin did not match a Faazio district. Pick the state and district below, or re-pin
                  the shop.
                </p>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="sell-area-state">State</label>
                    <select
                      id="sell-area-state"
                      value={areaCodes.stateCode}
                      onChange={(event) =>
                        onAreaChange({ stateCode: event.target.value, districtCode: "" })
                      }
                    >
                      <option value="">Choose a state</option>
                      {geo.states.map((state) => (
                        <option key={state.stateCode} value={state.stateCode}>
                          {state.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="sell-area-district">District</label>
                    <select
                      id="sell-area-district"
                      value={areaCodes.districtCode}
                      disabled={!areaCodes.stateCode || districtOptions.length === 0}
                      onChange={(event) => onAreaChange({ districtCode: event.target.value })}
                    >
                      <option value="">
                        {!areaCodes.stateCode
                          ? "Choose a state first"
                          : districtOptions.length === 0
                            ? "No districts in this state"
                            : "Choose a district"}
                      </option>
                      {districtOptions.map((district) => (
                        <option key={district.districtCode} value={district.districtCode}>
                          {district.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="sell-form-section">
        <h2 className="sell-form-title">What you sell</h2>

        <div className="field">
          <span className="sell-location-label" id="sell-app-label">
            Faazio vertical
          </span>
          <div className="sell-chips" role="radiogroup" aria-labelledby="sell-app-label">
            {APPS.map((app) => (
              <button
                key={app.value}
                type="button"
                role="radio"
                aria-checked={vendor.app === app.value}
                className="sell-chip"
                data-on={vendor.app === app.value ? "" : undefined}
                onClick={() => updateApp(app.value)}
              >
                {app.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sell-form-grid">
          <div className="field">
            <label htmlFor="sell-shop-category">
              {vendor.app === "FOOD" ? "Restaurant type" : "Shop category"}
            </label>
            <select
              id="sell-shop-category"
              value={vendor.categoryId}
              disabled={categories.rows.length === 0}
              onChange={(event) => {
                onVendorChange({
                  categoryId: event.target.value,
                  subCategoryId: "",
                  subCategoryIds: [],
                });
                setError("");
              }}
            >
              <option value="">{categoryPlaceholder}</option>
              {categories.rows.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
            {categories.status === "error" ? (
              <div className="field-retry-row">
                <span className="field-error" role="alert">
                  {categories.error}
                </span>
                <button
                  type="button"
                  className="field-retry"
                  onClick={() => setCategoryReload((n) => n + 1)}
                >
                  <HiOutlineArrowPath aria-hidden="true" />
                  Retry
                </button>
              </div>
            ) : null}
            {categories.status === "ready" && categories.rows.length === 0 ? (
              <span className="field-hint">Faazio has not published any categories for this vertical yet.</span>
            ) : null}
          </div>

          <div className="field">
            <span className="sell-location-label" id="sell-shop-subcategory-label">
              Sub-category
            </span>
            <button
              type="button"
              id="sell-shop-subcategory"
              className="sell-leaf-trigger"
              aria-labelledby="sell-shop-subcategory-label"
              aria-expanded={leafOpen}
              disabled={!vendor.categoryId || subCategories.rows.length === 0}
              onClick={() => {
                setLeafOpen((open) => !open);
                setError("");
              }}
            >
              <span className={pickedLeaves.length === 0 ? "sell-leaf-placeholder" : undefined}>
                {pickedLeaves.length === 0
                  ? subCategoryPlaceholder
                  : `${pickedLeaves.length} selected`}
              </span>
              <HiOutlineChevronDown aria-hidden="true" />
            </button>

            {pickedLeaves.length > 0 ? (
              <ul className="sell-leaf-chips" aria-label="Selected sub-categories">
                {pickedLeaves.map((id) => {
                  const label = subCategories.rows.find((row) => row.id === id)?.name ?? id;
                  return (
                    <li key={id}>
                      <span className="sell-leaf-chip">
                        {label}
                        <button
                          type="button"
                          aria-label={`Remove ${label}`}
                          onClick={() => toggleLeaf(id, false)}
                        >
                          <HiOutlineXMark aria-hidden="true" />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}

            {leafOpen ? (
              <div className="sell-leaf-menu">
                <input
                  type="search"
                  className="sell-leaf-search"
                  placeholder={`Search ${rootName} sub-categories`}
                  value={leafQuery}
                  onChange={(event) => setLeafQuery(event.target.value)}
                />
                <label className="sell-check sell-leaf-all">
                  <input
                    type="checkbox"
                    checked={allPicked}
                    onChange={(event) => toggleAll(event.target.checked)}
                  />
                  <span>All {rootName}</span>
                </label>
                <ul className="sell-leaf-list">
                  {leafRows.map((row) => (
                    <li key={row.id}>
                      <label className="sell-check">
                        <input
                          type="checkbox"
                          checked={pickedLeaves.includes(row.id)}
                          onChange={(event) => toggleLeaf(row.id, event.target.checked)}
                        />
                        <span>{row.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                {leafRows.length === 0 ? (
                  <p className="field-hint">No sub-category matches “{leafQuery.trim()}”.</p>
                ) : null}
                <p className="field-hint">
                  Pick every sub-category this shop sells — or “All {rootName}” to cover the whole
                  category.
                </p>
              </div>
            ) : null}
            {subCategories.status === "error" ? (
              <div className="field-retry-row">
                <span className="field-error" role="alert">
                  {subCategories.error}
                </span>
                <button
                  type="button"
                  className="field-retry"
                  onClick={() => setSubCategoryReload((n) => n + 1)}
                >
                  <HiOutlineArrowPath aria-hidden="true" />
                  Retry
                </button>
              </div>
            ) : null}
          </div>
        </div>

        {vendor.app === "FOOD" ? (
          <div className="field">
            <span className="sell-location-label" id="sell-diet-label">
              What does the restaurant serve?
            </span>
            <div className="sell-chips" role="radiogroup" aria-labelledby="sell-diet-label">
              {DIET_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={vendor.dietaryMode === option.value}
                  className="sell-chip"
                  data-on={vendor.dietaryMode === option.value ? "" : undefined}
                  onClick={() => {
                    onVendorChange({ dietaryMode: option.value as ShopDiet });
                    setError("");
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <span className="field-hint">
              Customers see this on the restaurant card and can filter Food by it. Pick “Veg &amp; Non-Veg”
              if the kitchen serves both.
            </span>
          </div>
        ) : null}

        <ShopPhotosField
          photos={vendor.photos}
          onChange={(photos) => {
            onVendorChange({ photos });
            setError("");
          }}
        />
      </div>

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="sell-step-actions">
        <button type="submit" className="btn btn-primary sell-submit">
          Continue to KYC and bank
        </button>
      </div>
    </form>
  );
}
