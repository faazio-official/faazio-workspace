import { useEffect, useState } from "react";
import { MapLocationPicker, type PickedLocation } from "./map-location-picker";
import { ShopPhotosField } from "./shop-photos-field";
import { fetchCategories, type Category } from "@/lib/gateway-client";
import {
  validateBusiness,
  type BusinessDraft,
  type ShopApp,
  type VendorDraft,
} from "@/lib/seller-registration";
import { mapsKey } from "@/lib/google-maps";

const CENTRE = { lat: 10.9254, lng: 79.838 };

const APPS: { value: ShopApp; label: string }[] = [
  { value: "MART", label: "FA MART" },
  { value: "FOOD", label: "Food" },
  { value: "PHARMA", label: "Pharma" },
];

export function StepBusiness({
  business,
  onBusinessChange,
  vendor,
  onVendorChange,
  onNext,
}: {
  business: BusinessDraft;
  onBusinessChange: (patch: Partial<BusinessDraft>) => void;
  vendor: VendorDraft;
  onVendorChange: (patch: Partial<VendorDraft>) => void;
  onNext: () => void;
}) {
  const [error, setError] = useState("");
  const [categories, setCategories] = useState<Category[]>([]);
  const [subCategories, setSubCategories] = useState<Category[]>([]);
  const [taxonomyError, setTaxonomyError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setCategories([]);
    setSubCategories([]);
    setTaxonomyError("");
    fetchCategories(vendor.app, undefined, controller.signal)
      .then((rows) => setCategories(rows.filter((row) => row.isActive && !row.parentId)))
      .catch(() => {
        if (!controller.signal.aborted)
          setTaxonomyError("The live category list could not be loaded.");
      });
    return () => controller.abort();
  }, [vendor.app]);

  useEffect(() => {
    const controller = new AbortController();
    setSubCategories([]);
    if (!vendor.categoryId) return () => controller.abort();
    fetchCategories(vendor.app, vendor.categoryId, controller.signal)
      .then((rows) => setSubCategories(rows.filter((row) => row.isActive)))
      .catch(() => {
        if (!controller.signal.aborted)
          setTaxonomyError("The live subcategory list could not be loaded.");
      });
    return () => controller.abort();
  }, [vendor.app, vendor.categoryId]);

  function next() {
    const problem = validateBusiness(business, vendor);
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    onNext();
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
      licenceNumber: "",
      licenceDocument: null,
    });
    setError("");
  }

  const pickedLocation: PickedLocation | null =
    vendor.latitude != null && vendor.longitude != null
      ? {
          latitude: vendor.latitude,
          longitude: vendor.longitude,
          address: vendor.address,
          stateName: vendor.stateName,
          districtName: vendor.districtName,
          districtPlaceId: "",
        }
      : null;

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
            <label htmlFor="sell-owner-phone">Owner mobile number</label>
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
            <label htmlFor="sell-business-address">Business address</label>
            <input
              id="sell-business-address"
              type="text"
              autoComplete="street-address"
              value={business.businessAddress}
              onChange={(event) => {
                onBusinessChange({ businessAddress: event.target.value });
                setError("");
              }}
            />
          </div>
        </div>
      </div>

      <div className="sell-form-section">
        <h2 className="sell-form-title">Shop details</h2>
        <div className="sell-form-grid">
          <div className="field">
            <label htmlFor="sell-shop-app">Faazio vertical</label>
            <select
              id="sell-shop-app"
              value={vendor.app}
              onChange={(event) => updateApp(event.target.value as ShopApp)}
            >
              {APPS.map((app) => (
                <option key={app.value} value={app.value}>
                  {app.label}
                </option>
              ))}
            </select>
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
            <label htmlFor="sell-shop-phone">Shop phone</label>
            <input
              id="sell-shop-phone"
              type="tel"
              inputMode="numeric"
              maxLength={10}
              value={vendor.phone.replace(/\D/g, "").slice(0, 10)}
              onChange={(event) => {
                onVendorChange({ phone: event.target.value.replace(/\D/g, "").slice(0, 10) });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-shop-address">Shop address</label>
            <input
              id="sell-shop-address"
              type="text"
              value={vendor.address}
              onChange={(event) => {
                onVendorChange({ address: event.target.value });
                setError("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="sell-shop-category">Category</label>
            <select
              id="sell-shop-category"
              value={vendor.categoryId}
              disabled={categories.length === 0}
              onChange={(event) => {
                onVendorChange({ categoryId: event.target.value, subCategoryId: "" });
                setError("");
              }}
            >
              <option value="">
                {categories.length ? "Choose a category" : "Loading categories…"}
              </option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sell-shop-subcategory">Sub-category</label>
            <select
              id="sell-shop-subcategory"
              value={vendor.subCategoryId}
              disabled={!vendor.categoryId || subCategories.length === 0}
              onChange={(event) => {
                onVendorChange({ subCategoryId: event.target.value });
                setError("");
              }}
            >
              <option value="">
                {vendor.categoryId ? "Choose a sub-category" : "Choose a category first"}
              </option>
              {subCategories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {taxonomyError ? (
          <p className="field-error" role="alert">
            {taxonomyError}
          </p>
        ) : null}

        <div className="field sell-location-field">
          <span className="sell-location-label">Shop location</span>
          {mapsKey() ? (
            <MapLocationPicker centre={CENTRE} value={pickedLocation} onChange={applyLocation} />
          ) : (
            <p className="field-error" role="alert">
              The map is not configured, so the shop cannot be pinned and the application cannot be
              submitted.
            </p>
          )}
        </div>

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
