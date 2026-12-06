import { useEffect, useState } from "react";
import { DocumentField } from "./document-field";
import { MapLocationPicker, type PickedLocation } from "./map-location-picker";
import { ShopPhotosField } from "./shop-photos-field";
import { fetchCategories, type Category } from "@/lib/gateway-client";
import { licenceFor, type ShopApp, type ShopDraft } from "@/lib/seller-registration";

const CENTRE = { lat: 10.9254, lng: 79.838 };

const APPS: { value: ShopApp; label: string }[] = [
  { value: "MART", label: "Faazio Mart" },
  { value: "FOOD", label: "Faazio Food" },
  { value: "PHARMA", label: "Faazio Pharma" },
];

/**
 * Step 2 — the shop: what it is, where it is, its licence and its photos.
 *
 * Categories and sub-categories come from the live taxonomy (`GET /categories`); the pin sets the
 * address and, on submit, the state/district the application is filed under.
 */
export function StepShop({
  form,
  pin,
  onChange,
  onPin,
  onSubmit,
  submitting,
  error,
  getToken,
  ownerId,
}: {
  form: ShopDraft;
  /** The picked location as a whole (the picker needs its place fields, not just coordinates). */
  pin: PickedLocation | null;
  onChange: (patch: Partial<ShopDraft>) => void;
  onPin: (place: PickedLocation) => void;
  onSubmit: () => void;
  submitting: boolean;
  error: string;
  getToken: () => Promise<string>;
  ownerId: string;
}) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [subCategories, setSubCategories] = useState<Category[]>([]);
  const [taxonomyError, setTaxonomyError] = useState("");
  const licence = licenceFor(form);

  useEffect(() => {
    const controller = new AbortController();
    setCategories([]);
    setSubCategories([]);
    setTaxonomyError("");
    fetchCategories(form.app)
      .then((rows) => {
        if (!controller.signal.aborted) setCategories(rows.filter((row) => row.isActive));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setTaxonomyError("The category list could not be loaded. Check your connection and reload.");
        }
      });
    return () => controller.abort();
  }, [form.app]);

  useEffect(() => {
    setSubCategories([]);
    if (!form.categoryId) return;
    const controller = new AbortController();
    fetchCategories(form.app, form.categoryId)
      .then((rows) => {
        if (!controller.signal.aborted) setSubCategories(rows.filter((row) => row.isActive));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setTaxonomyError("The sub-category list could not be loaded. Check your connection and reload.");
        }
      });
    return () => controller.abort();
  }, [form.app, form.categoryId]);

  return (
    <form
      className="sell-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="sell-form-grid">
        <div className="field">
          <label htmlFor="sell-shop-name">Shop name</label>
          <input
            id="sell-shop-name"
            type="text"
            autoComplete="organization"
            placeholder="The name customers will see"
            value={form.name}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-shop-phone">Shop contact number</label>
          <input
            id="sell-shop-phone"
            type="tel"
            inputMode="numeric"
            placeholder="98765 43210"
            value={form.phone}
            onChange={(event) => onChange({ phone: event.target.value.replace(/[^\d+]/g, "") })}
          />
        </div>
        <div className="field">
          <label htmlFor="sell-shop-app">Which Faazio app does it sell in?</label>
          <select
            id="sell-shop-app"
            value={form.app}
            onChange={(event) =>
              onChange({ app: event.target.value as ShopApp, categoryId: "", subCategoryId: "" })
            }
          >
            {APPS.map((app) => (
              <option key={app.value} value={app.value}>
                {app.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="sell-shop-category">Category</label>
          <select
            id="sell-shop-category"
            value={form.categoryId}
            disabled={categories.length === 0}
            onChange={(event) => onChange({ categoryId: event.target.value, subCategoryId: "" })}
          >
            <option value="">
              {categories.length === 0 ? "Loading categories…" : "Pick a category"}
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
            value={form.subCategoryId}
            disabled={subCategories.length === 0}
            onChange={(event) => onChange({ subCategoryId: event.target.value })}
          >
            <option value="">
              {!form.categoryId
                ? "Pick a category first"
                : subCategories.length === 0
                  ? "No sub-categories"
                  : "Pick a sub-category"}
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

      <div className="field">
        <label htmlFor="sell-shop-address">Shop address</label>
        <input
          id="sell-shop-address"
          type="text"
          placeholder="Search the shop address or pin it on the map"
          value={form.address}
          onChange={(event) => onChange({ address: event.target.value })}
        />
        <p className="field-hint">
          Pin the shop entrance — the pin sets the address, the district your application is filed
          under and the delivery radius.
        </p>
      </div>

      <MapLocationPicker
        centre={CENTRE}
        value={pin}
        onChange={onPin}
      />

      <div className="sell-form-grid">
        <div className="field">
          <label htmlFor="sell-licence-number">{licence.name} number</label>
          <input
            id="sell-licence-number"
            type="text"
            autoCapitalize="characters"
            placeholder={licence.required ? "Required for this app" : "Optional"}
            value={licence.number}
            onChange={(event) =>
              onChange(
                form.app === "PHARMA"
                  ? { drugLicenseNumber: event.target.value }
                  : { fssaiNumber: event.target.value },
              )
            }
          />
        </div>
      </div>

      <DocumentField
        id="sell-licence-doc"
        label={`${licence.name} document`}
        accept="image/jpeg,image/png,image/webp,application/pdf"
        hint={
          licence.required
            ? "A clear photo or PDF of the certificate."
            : "Optional for Mart — add it if you have one."
        }
        value={licence.doc}
        onChange={(next) =>
          onChange(form.app === "PHARMA" ? { drugLicenseDoc: next } : { fssaiDoc: next })
        }
        getToken={getToken}
        ownerId={ownerId}
      />

      <ShopPhotosField photos={form.photos} onChange={(photos) => onChange({ photos })} />

      <p className="field-hint">
        Platform fee for this app: {form.platformFeePct}% of each order. The partner team confirms it
        with you before the shop goes live.
      </p>

      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="sell-step-actions">
        <button type="submit" className="btn btn-primary sell-submit" disabled={submitting}>
          {submitting ? "Submitting your application…" : "Submit application"}
        </button>
      </div>
    </form>
  );
}
