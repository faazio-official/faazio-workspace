"use client";
// Seller menu builder. A restaurant owner builds a dish under a leaf sub-category of the superadmin
// taxonomy (a parent category is a section header, never selectable), uploads a photo instead of
// pasting a URL, and chooses Submit-for-Review vs Save-as-Draft — the seller never publishes: a dish
// goes live only on a Super Admin decision. The venue and dish ids are never typed: the shop comes
// from the active scope and the gateway derives the dish id.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Camera,
  ChevronDown,
  ChevronRight,
  ListFilter,
  Plus,
  Search,
  SlidersHorizontal,
  Store,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { HubHeader } from "@/components/sellers/shells";
import {
  EmptyState,
  PageHeader,
  PillTabs,
  Sheet,
  TextField,
  Toggle,
  VegMark,
} from "@/components/sellers/kit";
import { CategoryPicker } from "@/components/sellers/CategoryPicker";
import { ShopSetupGate } from "@/components/sellers/ShopStatusStrip";
import { AutoTransliterateFields } from "@/components/sellers/AutoTransliterateFields";
import { formatINR, parseRupeesToPaisa } from "@/lib/format";
import { resolveImage, uploadProductImage } from "@/lib/media/productImages";
import { SquareImageCropModal } from "@/components/media/SquareImageCropModal";
import { AvailabilitySlotsEditor, type TimeSlot } from "@/components/sellers/AvailabilitySlotsEditor";
import { assertUploadableImage } from "@/lib/media/imageCompression";
import { tamilFieldError } from "@/lib/tamil";
import { useSellerLocale, type SellerLanguage } from "@/lib/i18n/seller";
import {
  approveAddon,
  createAddon,
  delistAddon,
  deleteMenu,
  fetchSubcategoryAttributes,
  linkAddonToDish,
  listAddons,
  listMenuAddons,
  listMenuSections,
  setMenuInStock,
  setMenuStatus,
  unlinkAddonFromDish,
  upsertMenu,
  type CategoryRow,
  type DishOptionGroupDto,
  type MenuAttributeGroup,
  type MenuAttributeOption,
  type MenuDto,
  type StoreMenuSectionDto,
} from "@/lib/api";
import { StoreSectionsEditor } from "@/components/sellers/StoreSectionsEditor";
import { DishExtrasSheet, type NewAddonState } from "@/components/sellers/DishExtrasSheet";
import {
  useCategoryTree,
  useMenus,
  usePortalLoading,
  useSellerScope,
  useSubcategoryAttributes,
} from "@/lib/api/hooks";
import { cn } from "@/lib/utils";
import type { AddonRecord, MenuAddonRecord, MenuItemRecord, ProductStatus } from "@/data/types";

// CHANGES_REQUESTED and REJECTED are the two returned states a seller has to act on, so both stay
// filterable beside the working states (0240 — a returned dish is a queue of work, not noise).
const STATUSES: (ProductStatus | "ALL")[] = [
  "ALL",
  "DRAFT",
  "PENDING_REVIEW",
  "CHANGES_REQUESTED",
  "ACTIVE",
  "REJECTED",
  "DELISTED",
];

const STATUS_PILL: Record<ProductStatus, string> = {
  DRAFT: "bg-muted text-muted-foreground",
  PENDING_REVIEW: "bg-warning-soft text-warning",
  ACTIVE: "bg-success-soft text-success",
  CHANGES_REQUESTED: "bg-warning-soft text-warning",
  REJECTED: "bg-brand-soft text-brand",
  DELISTED: "bg-muted text-muted-foreground",
};

/** The board's plain-language status, so a seller reads "In Review" and not "PENDING REVIEW". */
const STATUS_LABEL: Record<ProductStatus, string> = {
  DRAFT: "Draft",
  PENDING_REVIEW: "In Review",
  ACTIVE: "Live",
  CHANGES_REQUESTED: "Changes Requested",
  REJECTED: "Rejected",
  DELISTED: "Delisted",
};

const DIETARY: { value: "VEG" | "NON_VEG" | "EGG"; label: string; dot: string }[] = [
  { value: "VEG", label: "Veg", dot: "bg-success" },
  { value: "NON_VEG", label: "Non-Veg", dot: "bg-red-600" },
  { value: "EGG", label: "Egg", dot: "bg-amber-500" },
];

type DietaryFacet = "veg" | "non_veg" | "egg" | "jain" | "vegan";

/** The taxonomy's Dietary Preference facet group (slug `dietary-preference`) mirrors the pill. */
function isDietaryGroup(group: MenuAttributeGroup): boolean {
  const slug = group.slug.trim().toLowerCase();
  const name = group.displayName.trim().toLowerCase();
  return slug === "dietary-preference" || slug.includes("dietary") || name.includes("dietary");
}

/** Which dietary facet an option is: the three primary diets plus the Jain / Vegan extras. */
function dietaryFacet(option: MenuAttributeOption): DietaryFacet | null {
  const label = option.label.trim().toLowerCase();
  if (label.includes("jain")) return "jain";
  if (label.includes("vegan")) return "vegan";
  if (label.includes("egg")) return "egg";
  if (label.includes("non")) return "non_veg";
  if (label.includes("veg")) return "veg";
  return null;
}

const CUISINE_SUGGESTIONS = [
  "South Indian",
  "North Indian",
  "Chettinad",
  "Biryani",
  "Chinese",
  "Tandoori",
  "Continental",
  "Desserts",
  "Beverages",
];

interface FormState {
  name: string;
  description: string;
  sectionId: string;
  subCategoryId: string;
  cuisine: string;
  dietaryType: "VEG" | "NON_VEG" | "EGG";
  storeSectionId: string;
  variantGroups: DishOptionGroupDto[];
  modifierGroups: DishOptionGroupDto[];
  price: string;
  mrp: string;
  nameTa: string;
  nameKn: string;
  nameHi: string;
  nameMl: string;
  descriptionTa: string;
  imageKey: string;
  imagePreview: string;
  imageFile: File | null;
  /** Pixel size of the cropped square (`imageFile`), declared to the media registry. */
  imageSize: { width: number; height: number } | null;
  /** Dish's own IST selling windows (0195); empty = inherit the shop's open/close hours. */
  availabilitySlots: TimeSlot[];
}

function emptyForm(): FormState {
  return {
    name: "",
    description: "",
    sectionId: "",
    subCategoryId: "",
    cuisine: "",
    dietaryType: "VEG",
    storeSectionId: "",
    variantGroups: [],
    modifierGroups: [],
    price: "",
    mrp: "",
    nameTa: "",
    nameKn: "",
    nameHi: "",
    nameMl: "",
    descriptionTa: "",
    imageKey: "",
    imagePreview: "",
    imageFile: null,
    imageSize: null,
    availabilitySlots: [],
  };
}

function toForm(m: MenuItemRecord): FormState {
  return {
    name: m.name,
    description: m.description ?? "",
    sectionId: m.sectionId ?? "",
    subCategoryId: m.subCategoryId ?? "",
    cuisine: m.cuisine ?? "",
    dietaryType: m.dietaryType ?? (m.isVeg === false ? "NON_VEG" : "VEG"),
    storeSectionId: m.storeSectionId ?? "",
    variantGroups: m.variantGroups ?? [],
    modifierGroups: m.modifierGroups ?? [],
    price: String(m.pricePaisa / 100),
    mrp: m.mrpPaisa != null ? String(m.mrpPaisa / 100) : "",
    nameTa: m.nameTa ?? "",
    nameKn: m.nameKn ?? "",
    nameHi: m.nameHi ?? "",
    nameMl: m.nameMl ?? "",
    descriptionTa: m.descriptionTa ?? "",
    imageKey: m.imageKey ?? "",
    imagePreview: m.imageKey ? (resolveImage(m.imageKey) ?? "") : "",
    imageFile: null,
    imageSize: null,
    availabilitySlots: m.availabilitySlots ?? [],
  };
}

/** Section headers (parent categories) and their leaf sub-categories, from the FOOD taxonomy tree. */
function useFoodTaxonomy() {
  const rows = useCategoryTree("FOOD");
  return useMemo(() => {
    const sections = rows.filter((r) => !r.parentId && r.isActive);
    const bySection = new Map<string, CategoryRow[]>();
    for (const section of sections) {
      bySection.set(
        section.id,
        rows.filter((r) => r.parentId === section.id && r.isActive),
      );
    }
    return { sections, bySection };
  }, [rows]);
}

/**
 * Lightweight auto-tagger: match the dish name against each option's label + keywords, scoped to the
 * chosen sub-category's groups. This is the "auto-detected — tap to adjust" 80% time-saver; every
 * match stays editable and nothing blocks saving.
 */
function detectAttributeOptions(name: string, groups: MenuAttributeGroup[]): string[] {
  const hay = name.toLowerCase();
  if (hay.trim().length < 3) return [];
  const out: string[] = [];
  const pickedGroups = new Set<string>();
  for (const group of groups) {
    for (const option of group.options) {
      const needles = [option.label, ...(option.keywords ?? [])]
        .map((s) => s.toLowerCase().trim())
        .filter((s) => s.length >= 3);
      if (!needles.some((n) => hay.includes(n))) continue;
      if (group.inputType === "single_select" && pickedGroups.has(group.id)) continue;
      out.push(option.id);
      if (group.inputType === "single_select") pickedGroups.add(group.id);
    }
  }
  return out;
}

/**
 * One facet's name in the console's language: the row's translated name when it carries one, else the
 * English name. A facet authored in English alone therefore reads English rather than blank.
 */
function facetName(
  row: { nameTa?: string; nameKn?: string; nameHi?: string; nameMl?: string },
  language: SellerLanguage,
  english: string,
): string {
  const translated =
    language === "ta"
      ? row.nameTa
      : language === "kn"
        ? row.nameKn
        : language === "hi"
          ? row.nameHi
          : language === "ml"
            ? row.nameMl
            : "";
  return (translated ?? "").trim() || english;
}

/**
 * One facet group rendered as a visual picker: its filter tabs on top (Chicken, Paneer, Vegetables…),
 * then a searchable grid of option cards. A 90-chip wall becomes five tabs of ~18 cards, and every
 * card reads in the console's language with the English name beneath it, so the seller picks by what
 * their shopper reads while the English label stays the key the dish tags reference.
 */
function AttributeGroupPicker({
  group,
  selected,
  suggested,
  onToggle,
}: {
  group: MenuAttributeGroup;
  selected: string[];
  suggested: Set<string>;
  onToggle: (group: MenuAttributeGroup, optionId: string) => void;
}) {
  const { language } = useSellerLocale();
  const [tab, setTab] = useState("ALL");
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const groupName = facetName(group, language, group.displayName);
  // Only the tabs this group actually carries, with their option counts.
  const tabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const option of group.options) {
      const key = (option.parentFilterTab ?? "").trim();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [group.options]);
  const activeTab = tab === "ALL" || tabs.some(([key]) => key === tab) ? tab : "ALL";
  const options = group.options.filter((option) => {
    if (activeTab !== "ALL" && (option.parentFilterTab ?? "").trim() !== activeTab) return false;
    if (!needle) return true;
    return [
      option.label,
      option.nameTa ?? "",
      option.nameKn ?? "",
      option.nameHi ?? "",
      option.nameMl ?? "",
    ].some((value) => value.toLowerCase().includes(needle)) ||
      (option.keywords ?? []).some((keyword) => keyword.toLowerCase().includes(needle));
  });
  const chosen = group.options.filter((option) => selected.includes(option.id)).length;
  const pills = [{ key: "ALL", count: group.options.length }];
  for (const [key, count] of tabs) pills.push({ key, count });
  return (
    <div className="space-y-2 rounded-xl border border-border bg-card p-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] font-semibold">
          <span lang={language}>{groupName}</span>
          {groupName === group.displayName ? null : (
            <span className="ml-1 font-normal text-muted-foreground">· {group.displayName}</span>
          )}
        </p>
        <span className="shrink-0 text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
          {group.inputType === "single_select" ? "Pick one" : "Any"}
          {chosen > 0 ? ` · ${chosen}` : ""} · optional
        </span>
      </div>

      {tabs.length > 0 ? (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {pills.map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => setTab(pill.key)}
              aria-pressed={activeTab === pill.key}
              className={cn(
                "flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold",
                activeTab === pill.key
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-card text-muted-foreground hover:bg-muted",
              )}
            >
              {pill.key === "ALL" ? "All" : pill.key}
              <span
                className={cn(
                  "rounded-full px-1.5 text-[10px]",
                  activeTab === pill.key ? "bg-background/20" : "bg-muted",
                )}
              >
                {pill.count}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {group.options.length > 8 ? (
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${group.displayName.toLowerCase()}…`}
          className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-[12px] outline-none focus:border-info"
        />
      ) : null}

      {options.length === 0 ? (
        <p className="px-1 text-[11px] text-muted-foreground">No option matches that search.</p>
      ) : (
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {options.map((option) => {
            const on = selected.includes(option.id);
            const auto = suggested.has(option.id);
            const name = facetName(option, language, option.label);
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={on}
                onClick={() => onToggle(group, option.id)}
                className={cn(
                  "flex min-h-11 items-center gap-1.5 rounded-xl border px-2 py-1.5 text-left transition-colors",
                  on
                    ? "border-foreground bg-foreground/5"
                    : "border-border bg-card hover:border-foreground/40",
                )}
              >
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center text-[10px] font-bold",
                    group.inputType === "single_select" ? "rounded-full" : "rounded",
                    on
                      ? "bg-foreground text-background"
                      : "border border-border text-transparent",
                  )}
                >
                  ✓
                </span>
                {option.iconUrl ? (
                  <img
                    src={option.iconUrl}
                    alt=""
                    className="h-4 w-4 shrink-0 rounded-full object-cover"
                  />
                ) : null}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium leading-tight">
                    <span lang={language}>{name}</span>
                  </span>
                  {name === option.label ? null : (
                    <span className="block truncate text-[10px] text-muted-foreground">
                      {option.label}
                    </span>
                  )}
                </span>
                {auto && on ? (
                  <span className="shrink-0 text-[8px] font-bold text-muted-foreground">auto</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SellerMenus() {
  const { sellerId, storeId, activeStore } = useSellerScope();
  const isFood = activeStore?.sector === "FOOD";
  const loading = usePortalLoading();
  const { sections, bySection } = useFoodTaxonomy();

  const [tab, setTab] = useState<"dishes" | "addons" | "sections">("dishes");
  const [storeSections, setStoreSections] = useState<StoreMenuSectionDto[]>([]);
  const loadStoreSections = useCallback(() => {
    if (!storeId) {
      setStoreSections([]);
      return;
    }
    listMenuSections(storeId)
      .then(setStoreSections)
      .catch(() => setStoreSections([]));
  }, [storeId]);
  useEffect(() => {
    loadStoreSections();
  }, [loadStoreSections]);
  const [status, setStatus] = useState<ProductStatus | "ALL">("ALL");
  // The board is the seller's own section structure, so a chip narrows it to one section header
  // instead of scrolling past every other one. "ALL" keeps the whole menu.
  const [sectionFilter, setSectionFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<MenuItemRecord | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [busy, setBusy] = useState(false);
  // Deleting a dish is destructive and had no confirmation: the trash icon now arms a confirm
  // inside the same footer, so a stray tap can never remove a live dish.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [translationsOpen, setTranslationsOpen] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null);
  const [categoryPicker, setCategoryPicker] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Facet tags: groups come from the superadmin definition for the picked sub-category. Selections
  // are optional, and the dish name auto-suggests matching chips ("auto-detected — tap to adjust").
  const { groups: attrGroups, loading: attrLoading } = useSubcategoryAttributes(
    form.subCategoryId || undefined,
  );
  const [attrSelected, setAttrSelected] = useState<string[]>([]);
  const [attrTouched, setAttrTouched] = useState<Set<string>>(() => new Set());
  const [attrSuppressed, setAttrSuppressed] = useState<Set<string>>(() => new Set());
  const pickedCategory = useMemo(
    () => (bySection.get(form.sectionId) ?? []).find((c) => c.id === form.subCategoryId),
    [bySection, form.sectionId, form.subCategoryId],
  );
  const suggestedOptions = useMemo(
    () => new Set(detectAttributeOptions(form.name, attrGroups)),
    [form.name, attrGroups],
  );
  const pickedSectionName = useMemo(
    () => (form.sectionId ? sections.find((s) => s.id === form.sectionId)?.name : undefined),
    [sections, form.sectionId],
  );
  // The one dietary source of truth: the taxonomy's Dietary Preference facet mirrors the pill.
  const dietaryGroup = useMemo(() => attrGroups.find(isDietaryGroup), [attrGroups]);
  const dietOptionIds = useMemo(() => {
    const map = new Map<DietaryFacet, string>();
    if (!dietaryGroup) return map;
    for (const option of dietaryGroup.options) {
      const facet = dietaryFacet(option);
      if (facet && !map.has(facet)) map.set(facet, option.id);
    }
    return map;
  }, [dietaryGroup]);
  const primaryDietIds = useMemo(
    () =>
      new Set(
        [dietOptionIds.get("veg"), dietOptionIds.get("non_veg"), dietOptionIds.get("egg")].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    [dietOptionIds],
  );
  const visibleSuggestedOptions = useMemo(
    () => new Set([...suggestedOptions].filter((id) => !primaryDietIds.has(id))),
    [suggestedOptions, primaryDietIds],
  );
  const activeDietId =
    form.dietaryType === "VEG"
      ? dietOptionIds.get("veg")
      : form.dietaryType === "NON_VEG"
        ? dietOptionIds.get("non_veg")
        : dietOptionIds.get("egg");
  const visibleAttrGroups = useMemo(
    () => attrGroups.filter((g) => g.id !== dietaryGroup?.id),
    [attrGroups, dietaryGroup],
  );
  const extraDietOptions = useMemo(
    () =>
      dietaryGroup
        ? dietaryGroup.options.filter((option) => {
            const facet = dietaryFacet(option);
            return facet === "jain" || facet === "vegan";
          })
        : [],
    [dietaryGroup],
  );
  // Category-matched placeholder: never "Mutton Biryani" while a Dosa leaf is picked.
  const namePlaceholder = useMemo(() => {
    const leaf = pickedCategory?.name?.trim() ?? "";
    if (!leaf) return "e.g. Masala Dosa";
    const lower = leaf.toLowerCase();
    if (lower.includes("biryani")) return "e.g. Mutton Biryani";
    if (lower.includes("dosa")) return "e.g. Masala Dosa";
    return `e.g. ${leaf}`;
  }, [pickedCategory]);

  const [addons, setAddons] = useState<AddonRecord[]>([]);
  const [links, setLinks] = useState<MenuAddonRecord[]>([]);
  const [addonsLoading, setAddonsLoading] = useState(false);
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  const [newAddon, setNewAddon] = useState<NewAddonState>({
    name: "",
    group: "Extras",
    price: "",
    isVeg: true,
  });
  const [creatingAddon, setCreatingAddon] = useState(false);

  // Dishes of the active shop, narrowed by the status filter and the search box. The counts below
  // are read from this list *before* the section chip, so a pill never reads 0 only because another
  // section is selected.
  const scopedMenus = useMenus({ sellerId, venueId: storeId || undefined, status }).filter((m) => {
    if (!query) return true;
    const q = query.toLowerCase();
    return (
      m.name.toLowerCase().includes(q) ||
      (m.subCategoryName ?? "").toLowerCase().includes(q) ||
      (m.sectionName ?? "").toLowerCase().includes(q)
    );
  });

  // Most-used cuisine across this shop's existing dishes: the silent default for a new dish.
  const storeMenus = useMenus({ sellerId, venueId: storeId || undefined });
  const defaultCuisine = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of storeMenus) {
      const c = (m.cuisine ?? "").trim();
      if (!c) continue;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    let best = "";
    let bestCount = 0;
    for (const [c, n] of counts) {
      if (n > bestCount) {
        best = c;
        bestCount = n;
      }
    }
    return best;
  }, [storeMenus]);

  const leafCounts = useMemo(() => {
    const out = new Map<string, number>();
    for (const m of scopedMenus) {
      const key = m.subCategoryId ?? "";
      if (!key) continue;
      out.set(key, (out.get(key) ?? 0) + 1);
    }
    return out;
  }, [scopedMenus]);

  const sectionCounts = useMemo(() => {
    const out = new Map<string, number>();
    for (const m of scopedMenus) {
      const key = m.sectionId ?? "";
      if (!key) continue;
      out.set(key, (out.get(key) ?? 0) + 1);
    }
    return out;
  }, [scopedMenus]);

  const menus =
    sectionFilter === "ALL"
      ? scopedMenus
      : scopedMenus.filter((m) => (m.sectionId ?? "") === sectionFilter);

  const refreshAddons = useCallback(async () => {
    if (!storeId) {
      setAddons([]);
      setLinks([]);
      return;
    }
    setAddonsLoading(true);
    try {
      const [nextAddons, nextLinks] = await Promise.all([
        listAddons({ venueId: storeId }),
        listMenuAddons(storeId),
      ]);
      setAddons(nextAddons);
      setLinks(nextLinks);
    } catch {
      setAddons([]);
      setLinks([]);
    } finally {
      setAddonsLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    void refreshAddons();
  }, [refreshAddons]);

  // Rebuild the effective selection from manual picks + name-based suggestions. A chip the seller
  // explicitly removed is suppressed until they re-pick it, so the auto-tagger never fights them.
  // The primary dietary facet (Veg / Non-Veg / Egg) is never stored as a manual pick: it always
  // derives from the Row 2 pill, the single source of truth, so one pill taps on both sides.
  useEffect(() => {
    if (attrGroups.length === 0) return;
    const valid = new Set(attrGroups.flatMap((g) => g.options.map((o) => o.id)));
    setAttrSelected((prev) => {
      const manual = prev.filter(
        (id) => attrTouched.has(id) && valid.has(id) && !primaryDietIds.has(id),
      );
      const next = new Set(manual);
      for (const id of suggestedOptions) {
        if (!attrSuppressed.has(id) && valid.has(id) && !primaryDietIds.has(id)) next.add(id);
      }
      if (activeDietId && valid.has(activeDietId)) next.add(activeDietId);
      return [...next];
    });
  }, [attrGroups, attrTouched, attrSuppressed, suggestedOptions, primaryDietIds, activeDietId]);

  function resetAttributes() {
    setAttrSelected([]);
    setAttrTouched(new Set());
    setAttrSuppressed(new Set());
  }

  function toggleAttribute(group: MenuAttributeGroup, optionId: string) {
    const groupIds = new Set(group.options.map((o) => o.id));
    const wasSelected = attrSelected.includes(optionId);
    setAttrSelected((prev) => {
      if (group.inputType === "single_select") {
        const cleared = prev.filter((id) => !groupIds.has(id));
        return wasSelected ? cleared : [...cleared, optionId];
      }
      return wasSelected ? prev.filter((id) => id !== optionId) : [...prev, optionId];
    });
    setAttrTouched((prev) => new Set(prev).add(optionId));
    setAttrSuppressed((prev) => {
      const next = new Set(prev);
      if (wasSelected) next.add(optionId);
      else next.delete(optionId);
      return next;
    });
  }

  /** Jain / Vegan are extra tags on the same facet group, so they toggle independently. */
  function toggleExtraDiet(optionId: string) {
    const wasSelected = attrSelected.includes(optionId);
    setAttrSelected((prev) =>
      wasSelected ? prev.filter((id) => id !== optionId) : [...prev, optionId],
    );
    setAttrTouched((prev) => new Set(prev).add(optionId));
    setAttrSuppressed((prev) => {
      const next = new Set(prev);
      if (wasSelected) next.add(optionId);
      else next.delete(optionId);
      return next;
    });
  }

  function openCreate(sectionId?: string) {
    setEditing(null);
    setForm({
      ...emptyForm(),
      cuisine: defaultCuisine,
      ...(sectionId ? { sectionId } : {}),
    });
    resetAttributes();
    setSelectedAddons([]);
    setMoreOpen(false);
    setHoursOpen(false);
    setTranslationsOpen(false);
    setExtrasOpen(false);
    setConfirmingDelete(false);
    setOpen(true);
  }

  function openEdit(m: MenuItemRecord) {
    setEditing(m);
    setForm(toForm(m));
    setAttrSelected(m.attributeOptionIds ?? []);
    setAttrTouched(new Set(m.attributeOptionIds ?? []));
    setAttrSuppressed(new Set());
    setSelectedAddons(
      links.filter((l) => l.venueId === m.venueId && l.dishId === m.dishId).map((l) => l.addonId),
    );
    setMoreOpen(false);
    setHoursOpen(false);
    setTranslationsOpen(false);
    setExtrasOpen(false);
    setConfirmingDelete(false);
    setOpen(true);
  }

  function ingestPhoto(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    try {
      assertUploadableImage(file);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Pick an image file.");
      return;
    }
    // The locked 1:1 crop runs before anything is kept: the cropped square is the real upload, so
    // the preview already shows exactly what shoppers get.
    setPendingPhoto(file);
  }

  function acceptCroppedPhoto(cropped: File, dimensions: { width: number; height: number }) {
    setPendingPhoto(null);
    if (form.imagePreview.startsWith("blob:")) URL.revokeObjectURL(form.imagePreview);
    // Preview from the cropped blob; the real upload happens on save so an abandoned form never
    // leaves an orphaned asset behind.
    setForm((f) => ({
      ...f,
      imageFile: cropped,
      imagePreview: URL.createObjectURL(cropped),
      imageSize: dimensions,
    }));
  }

  async function save(intent: "PENDING_REVIEW" | "DRAFT") {
    if (!isFood) return;
    if (!storeId) {
      toast.error("Pick a shop before adding a dish.");
      return;
    }
    if (!form.name.trim()) {
      toast.error("Dish name is required.");
      return;
    }
    if (!form.subCategoryId) {
      toast.error("Pick a category.");
      return;
    }
    const pricePaisa = parseRupeesToPaisa(form.price);
    if (!form.price.trim() || pricePaisa < 0) {
      toast.error("Enter a price of ₹0 or more.");
      return;
    }
    const mrpRaw = form.mrp.trim();
    const mrpPaisa = mrpRaw === "" ? undefined : parseRupeesToPaisa(mrpRaw);
    if (mrpPaisa != null && mrpPaisa < pricePaisa) {
      toast.error("MRP must be greater than or equal to the selling price.");
      return;
    }
    const nameTaError = tamilFieldError(form.nameTa, 200, "Tamil dish name");
    if (nameTaError) {
      toast.error(nameTaError);
      return;
    }
    const descTaError = tamilFieldError(form.descriptionTa, 2000, "Tamil description");
    if (descTaError) {
      toast.error(descTaError);
      return;
    }

    const dto: MenuDto = {
      venueId: storeId,
      ...(editing ? { dishId: editing.dishId } : {}),
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      sectionId: form.sectionId || undefined,
      subCategoryId: form.subCategoryId,
      // Display names for the optimistic record: the gateway derives both from the leaf, so this
      // only lets the board put the dish under its real header without waiting for a reload.
      sectionName: sections.find((s) => s.id === form.sectionId)?.name,
      subCategoryName: pickedCategory?.name,
      dietaryType: form.dietaryType,
      price: pricePaisa / 100,
      mrp: mrpPaisa != null ? mrpPaisa / 100 : undefined,
      isVeg: form.dietaryType === "VEG",
      cuisine: form.cuisine.trim() || undefined,
      ...(form.nameTa.trim() ? { nameTa: form.nameTa.trim() } : {}),
      ...(form.descriptionTa.trim() ? { descriptionTa: form.descriptionTa.trim() } : {}),
      ...(form.imageKey ? { imageKey: form.imageKey } : {}),
      ...(form.imageFile ? { imageFile: form.imageFile } : {}),
      ...(form.imageFile && form.imageSize ? { imageSize: form.imageSize } : {}),
      attributeOptionIds: attrSelected,
      storeSectionId: form.storeSectionId || undefined,
      variantGroups: form.variantGroups,
      modifierGroups: form.modifierGroups,
      availabilitySlots: form.availabilitySlots,
      // The open dish in the four translated languages (0214). The boxes were filled from the
      // English name by default and every box stays editable; the gateway re-checks each script,
      // stores the map and spells any language left blank. A blank box is simply not sent.
      translations: {
        ...(form.nameTa.trim() ? { ta: { name: form.nameTa.trim() } } : {}),
        ...(form.nameKn.trim() ? { kn: { name: form.nameKn.trim() } } : {}),
        ...(form.nameHi.trim() ? { hi: { name: form.nameHi.trim() } } : {}),
        ...(form.nameMl.trim() ? { ml: { name: form.nameMl.trim() } } : {}),
      },
      sellerId,
    };

    setBusy(true);
    try {
      const saved = await upsertMenu(dto);
      // The gateway creates every dish as DRAFT, and a dish can only go live on an admin's
      // decision (0240 — the seller role is refused ACTIVE), so Submit for review follows the
      // save with a PENDING_REVIEW transition. A shop that is not live yet leaves the dish saved
      // as a draft and the seller is told why instead of seeing a bare failure after the write
      // already succeeded.
      if (intent === "PENDING_REVIEW" && saved.status !== "PENDING_REVIEW") {
        try {
          await setMenuStatus(storeId, saved.dishId, "PENDING_REVIEW");
        } catch (submitError) {
          toast.error(`${saved.name} is saved as a draft`, {
            description:
              submitError instanceof Error && submitError.message
                ? submitError.message
                : "Could not send the dish for review — try again.",
          });
          setOpen(false);
          return;
        }
      }
      // Persist the drawer's add-on checklist (only meaningful once the dish has an id).
      if (saved.dishId) {
        const before = links
          .filter((l) => l.venueId === storeId && l.dishId === saved.dishId)
          .map((l) => l.addonId);
        const toLink = selectedAddons.filter((id) => !before.includes(id));
        const toUnlink = before.filter((id) => !selectedAddons.includes(id));
        await Promise.all([
          ...toLink.map((id) => linkAddonToDish(storeId, saved.dishId, id)),
          ...toUnlink.map((id) => unlinkAddonFromDish(storeId, saved.dishId, id)),
        ]);
        if (toLink.length || toUnlink.length) await refreshAddons();
      }
      toast.success(
        editing
          ? `${saved.name} updated`
          : intent === "PENDING_REVIEW"
            ? `${saved.name} sent for review`
            : `${saved.name} saved as draft`,
      );
      setOpen(false);
    } catch (err) {
      toast.error("Could not save the dish", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function createNewAddon() {
    if (!storeId) return;
    const pricePaisa = parseRupeesToPaisa(newAddon.price);
    if (!newAddon.name.trim() || pricePaisa <= 0) {
      toast.error("Give the add-on a name and a price above ₹0.");
      return;
    }
    setCreatingAddon(true);
    try {
      const created = await createAddon({
        venueId: storeId,
        name: newAddon.name.trim(),
        groupName: newAddon.group.trim() || "Extras",
        pricePaisa,
        isVeg: newAddon.isVeg,
      });
      // Align with dish publishing: a freshly created add-on goes live immediately for the owner.
      try {
        await approveAddon(created.addonId);
      } catch {
        /* the add-on stays DRAFT; the owner can publish it from the Add-ons tab */
      }
      setNewAddon({ name: "", group: newAddon.group, price: "", isVeg: true });
      setSelectedAddons((prev) => [...prev, created.addonId]);
      await refreshAddons();
      toast.success(`${created.name} created`);
    } catch {
      toast.error("Could not create the add-on");
    } finally {
      setCreatingAddon(false);
    }
  }

  async function toggleAvailability(m: MenuItemRecord, next: boolean) {
    try {
      // Switching a dish back on is a submission, not a publication: the seller role is refused
      // ACTIVE (0240), so the dish goes into the Super Admin queue and the seller is told which
      // state it is in. Pulling it (DELISTED) is the seller's own call and is immediate.
      await setMenuStatus(m.venueId, m.dishId, next ? "PENDING_REVIEW" : "DELISTED");
      if (!next) {
        toast.success(`${m.name} hidden from your menu`, {
          description:
            "A hidden dish is removed from the customer menu, search and your restaurant page. It is not a stock state.",
        });
      } else if (m.status === "CHANGES_REQUESTED" || m.status === "REJECTED") {
        toast.success(`${m.name} sent for review`, {
          description: "A super admin re-checks a returned dish before it goes live.",
        });
      } else {
        toast.success(`${m.name} submitted for review`, {
          description: "It goes live on your menu once a super admin approves it.",
        });
      }
    } catch {
      toast.error("Could not change the dish visibility");
    }
  }

  /**
   * Stock is its own fact: a sold-out dish stays on the menu (shoppers see it as sold out) and is
   * only hidden from ordering. Delisting is the separate switch beside it.
   */
  async function toggleInStock(m: MenuItemRecord, next: boolean) {
    try {
      await setMenuInStock(m.venueId, m.dishId, next);
      toast.success(next ? `${m.name} is back in stock` : `${m.name} marked sold out — still listed`);
    } catch {
      toast.error("Could not change the dish stock");
    }
  }

  async function toggleAddonLive(a: AddonRecord, next: boolean) {
    try {
      if (next) await approveAddon(a.addonId);
      else await delistAddon(a.addonId);
      await refreshAddons();
    } catch {
      toast.error("Could not change the add-on");
    }
  }

  async function removeDish(m: MenuItemRecord) {
    try {
      await deleteMenu(m.venueId, m.dishId);
      toast.success(`${m.name} removed`);
      setConfirmingDelete(false);
      setOpen(false);
    } catch {
      toast.error("Could not remove the dish");
    }
  }

  const subCategoriesFor = (sectionId: string) => bySection.get(sectionId) ?? [];

  /** Pick a leaf sub-category and re-scope the facet tags — the sheet picker and the chips share it. */
  function pickSubCategory(id: string) {
    const sectionId = sections.find((s) => subCategoriesFor(s.id).some((c) => c.id === id))?.id;
    setForm((f) => ({ ...f, sectionId: sectionId ?? f.sectionId, subCategoryId: id }));
    resetAttributes();
  }

  /**
   * Filter the board to a section and scroll to the anchor once the filtered list has painted. The
   * jump sheet sets the same `sectionFilter` the removed chip rail used, so nothing else changes.
   */
  function jumpTo(anchor: string, sectionId: string) {
    setSectionFilter(sectionId);
    setJumpOpen(false);
    window.setTimeout(() => {
      document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  }

  /** The section the board is narrowed to, for the floating button's badge (empty = all items). */
  const activeSectionName =
    sectionFilter === "ALL" ? "" : (sections.find((s) => s.id === sectionFilter)?.name ?? "");
  // One clean category picker: no internal GST or taxonomy jargon in the seller form (GST stays
  // in backend/billing). The leaf id still travels unchanged in the payload.
  const categoryOptions = sections.flatMap((section) =>
    subCategoriesFor(section.id).map((c) => ({
      id: c.id,
      name: c.name,
      group: section.name,
      count: leafCounts.get(c.id) ?? 0,
    })),
  );
  const discountPct = (() => {
    const p = parseRupeesToPaisa(form.price);
    const m = form.mrp.trim() ? parseRupeesToPaisa(form.mrp) : 0;
    if (!m || m <= p) return 0;
    return Math.round(((m - p) / m) * 100);
  })();
  // Row 4 summary chips: "2 sizes · 1 extra".
  const extrasSummary = useMemo(() => {
    const sizes = form.variantGroups.reduce((n, g) => n + g.options.length, 0);
    const extras =
      form.modifierGroups.reduce((n, g) => n + g.options.length, 0) + selectedAddons.length;
    return [
      sizes > 0 ? `${sizes} ${sizes === 1 ? "size" : "sizes"}` : "",
      extras > 0 ? `${extras} ${extras === 1 ? "extra" : "extras"}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }, [form.variantGroups, form.modifierGroups, selectedAddons]);

  // Group the (filtered) dishes by section → sub-category, the way the customer app shows them.
  // `id` is kept so the jump sheet can scroll to a section (and to one leaf inside it).
  const grouped = useMemo(() => {
    const out = new Map<
      string,
      { id: string; label: string; subs: Map<string, { label: string; items: MenuItemRecord[] }> }
    >();
    for (const m of menus) {
      const sectionKey = m.sectionId ?? m.sectionName ?? "uncategorised";
      const sectionLabel = m.sectionName || sections.find((s) => s.id === m.sectionId)?.name || "Uncategorised";
      const subKey = m.subCategoryId ?? m.subCategoryName ?? "uncategorised";
      const subLabel =
        m.subCategoryName ||
        [...bySection.values()].flat().find((c) => c.id === m.subCategoryId)?.name ||
        "Uncategorised";
      if (!out.has(sectionKey)) {
        out.set(sectionKey, { id: sectionKey, label: sectionLabel, subs: new Map() });
      }
      const section = out.get(sectionKey)!;
      if (!section.subs.has(subKey)) section.subs.set(subKey, { label: subLabel, items: [] });
      section.subs.get(subKey)!.items.push(m);
    }
    return [...out.values()];
  }, [menus, sections, bySection]);

  const addonGroups = useMemo(() => {
    const out = new Map<string, AddonRecord[]>();
    for (const a of addons) {
      const key = a.groupName?.trim() || "Extras";
      if (!out.has(key)) out.set(key, []);
      out.get(key)!.push(a);
    }
    return [...out.entries()];
  }, [addons]);

  // Bottom-right category jump: one sheet instead of a chip rail above the list.
  const [jumpOpen, setJumpOpen] = useState(false);

  // Facet labels for the board: one read per sub-category on the menu (cached for the visit), so a
  // card can badge "Grilled Chicken · Brioche" without a taxonomy call per dish.
  const specCache = useRef<Set<string>>(new Set());
  const [specLabels, setSpecLabels] = useState<Record<string, { group: string; label: string }>>({});
  const menuSubCategories = useMemo(() => {
    const out = new Set<string>();
    for (const m of menus) if (m.subCategoryId) out.add(m.subCategoryId);
    return [...out];
  }, [menus]);
  useEffect(() => {
    const missing = menuSubCategories.filter((id) => !specCache.current.has(id)).slice(0, 12);
    if (missing.length === 0) return;
    for (const id of missing) specCache.current.add(id);
    void Promise.all(
      missing.map((id) => fetchSubcategoryAttributes(id).catch(() => [] as MenuAttributeGroup[])),
    ).then((lists) => {
      const found: Record<string, { group: string; label: string }> = {};
      for (const groups of lists) {
        for (const group of groups) {
          for (const option of group.options) {
            found[option.id] = { group: group.displayName, label: option.label };
          }
        }
      }
      if (Object.keys(found).length === 0) return;
      setSpecLabels((prev) => ({ ...prev, ...found }));
    });
  }, [menuSubCategories]);

  // The specs picked in the open drawer, resolved so the strip can name and remove each one.
  // The Dietary Preference facet is excluded: the Row 2 pill is its one visible control.
  const selectedSpecs = useMemo(
    () =>
      visibleAttrGroups.flatMap((group) =>
        group.options
          .filter((option) => attrSelected.includes(option.id))
          .map((option) => ({ group, option })),
      ),
    [visibleAttrGroups, attrSelected],
  );
  /** Up to three resolved spec labels for a board card. */
  const specBadges = useCallback(
    (m: MenuItemRecord) =>
      (m.attributeOptionIds ?? [])
        .map((id) => specLabels[id])
        .filter((spec): spec is { group: string; label: string } => Boolean(spec))
        .slice(0, 3),
    [specLabels],
  );
  /** Enabled paid add-ons linked to one dish, for the card's "+N paid add-ons" badge. */
  const paidAddonCount = useCallback(
    (m: MenuItemRecord) =>
      links.filter((l) => l.venueId === m.venueId && l.dishId === m.dishId && l.enabled !== false)
        .length,
    [links],
  );

  if (activeStore && !isFood) {
    return (
      <>
        <PageHeader title="Menu" sub="Catalog" />
        <div className="space-y-3 px-4 pt-3 pb-8">
          <EmptyState
            icon={<BookOpen className="h-12 w-12" strokeWidth={1.2} />}
            text="Menus are only available for Food shops. Mart and Pharmacy shops manage listings from Products and Inventory."
          />
          <div className="flex gap-2">
            <Link
              href="/seller/products"
              className="flex-1 rounded-xl bg-foreground px-4 py-2.5 text-center text-xs font-semibold text-background"
            >
              Products
            </Link>
            <Link
              href="/seller/stores"
              className="flex-1 rounded-xl bg-info-soft px-4 py-2.5 text-center text-xs font-semibold text-info"
            >
              Your stores
            </Link>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <HubHeader
        actions={
          <>
            <Link
              href="/seller/stores"
              aria-label="Store hours and FSSAI"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted sm:h-8 sm:w-8"
            >
              <Store className="h-4 w-4" />
            </Link>
            <button
              onClick={() => {
                setTab("dishes");
                openCreate();
              }}
              className="flex items-center gap-1 rounded-xl bg-foreground px-3 py-2 text-xs font-semibold text-background"
            >
              <Plus className="h-3.5 w-3.5" />
              Add dish
            </button>
          </>
        }
      />

      <div className="space-y-3 px-4 pt-3 pb-6">
        <PillTabs
          tabs={[
            { key: "dishes", label: "Dishes", count: menus.length },
            { key: "addons", label: "Add-ons & Customizations", count: addons.length },
            { key: "sections", label: "Sections", count: storeSections.length },
          ]}
          value={tab}
          onChange={setTab}
        />

        {tab === "sections" ? (
          <StoreSectionsEditor
            venueId={storeId}
            sections={storeSections}
            onChanged={loadStoreSections}
          />
        ) : null}

        {tab === "dishes" ? (
          <>
            <div className="flex items-center gap-2">
              <div className="flex flex-1 items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
                <Search className="h-4 w-4 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search dish, section or sub-category"
                  className="w-full bg-transparent text-sm outline-none"
                />
              </div>
              <button
                aria-label="Filters"
                onClick={() => setFiltersOpen(true)}
                className={cn(
                  "rounded-xl border p-2",
                  status !== "ALL"
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-card",
                )}
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
            </div>

            {/* The section rail moved into the bottom-right "Menu" button + jump sheet: a chip row
                above the list cost a line of vertical space on every phone and could not reach an
                individual sub-category. The sheet drives the same `sectionFilter`. */}

            {loading && menus.length === 0 ? (
              <div className="space-y-3">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-20 animate-pulse rounded-2xl bg-muted" />
                ))}
              </div>
            ) : menus.length === 0 ? (
              <EmptyState
                text={
                  sectionFilter !== "ALL"
                    ? "No dishes in this section yet — tap Menu, pick “All items”, or add a dish here"
                    : "No dishes yet — add a dish under a sub-category, or change the status filter"
                }
              />
            ) : (
              // Two columns from md up: on a desktop the board uses the width the phone cannot,
              // and CSS columns keep a section's dishes together instead of splitting them.
              <div className="space-y-4 md:columns-2 md:gap-4 md:space-y-0">
                {grouped.map((section) => (
                  <section
                    key={section.id}
                    id={`menu-section-${section.id}`}
                    className="scroll-mt-28 space-y-2 md:mb-4 md:break-inside-avoid"
                  >
                    <div className="flex items-center justify-between gap-2 px-1">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                        {section.label}
                      </p>
                      {sections.some((s) => s.id === section.id) ? (
                        <button
                          type="button"
                          onClick={() => openCreate(section.id)}
                          aria-label={`Add dish in ${section.label}`}
                          className="inline-flex items-center gap-0.5 rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-semibold text-muted-foreground hover:border-info hover:text-info"
                        >
                          <Plus className="h-3 w-3" /> Add
                        </button>
                      ) : null}
                    </div>
                    {[...section.subs.entries()].map(([subKey, sub]) => (
                      <div
                        key={subKey}
                        id={`menu-sub-${subKey}`}
                        className="scroll-mt-28 space-y-2"
                      >
                        <p className="px-1 text-xs font-semibold text-muted-foreground">{sub.label}</p>
                        {sub.items.map((m) => (
                          <div
                            key={`${m.venueId}:${m.dishId}`}
                            className="rounded-2xl border border-border bg-card p-3"
                          >
                            <div className="flex items-start gap-3">
                              {m.imageKey && resolveImage(m.imageKey) ? (
                                <img
                                  src={resolveImage(m.imageKey) ?? ""}
                                  alt=""
                                  className="h-14 w-14 shrink-0 rounded-xl object-cover"
                                />
                              ) : null}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <VegMark veg={m.dietaryType === "VEG" || (m.dietaryType == null && m.isVeg !== false)} />
                                  <p className="truncate text-sm font-semibold">{m.name}</p>
                                </div>
                                {m.nameTa ? (
                                  <p lang="ta" className="truncate text-[11px] text-muted-foreground">
                                    {m.nameTa}
                                  </p>
                                ) : null}
                                <div className="mt-1 flex items-center gap-2 text-xs">
                                  <b>{formatINR(m.pricePaisa)}</b>
                                  {m.mrpPaisa != null && m.mrpPaisa > m.pricePaisa ? (
                                    <span className="text-[10px] text-muted-foreground line-through">
                                      {formatINR(m.mrpPaisa)}
                                    </span>
                                  ) : null}
                                  <span
                                    className={cn(
                                      "ml-auto shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase",
                                      STATUS_PILL[m.status],
                                    )}
                                  >
                                    {STATUS_LABEL[m.status] ?? m.status.replace(/_/g, " ")}
                                  </span>
                                </div>
                                {/* The admin's note is the whole answer to "why is this dish not
                                    live?", so a returned dish carries it on the row itself. */}
                                {m.reviewReason &&
                                (m.status === "CHANGES_REQUESTED" || m.status === "REJECTED") ? (
                                  <p
                                    title={m.reviewReason}
                                    className="mt-1.5 rounded-lg bg-warning-soft px-2 py-1.5 text-[11px] font-medium text-warning"
                                  >
                                    {m.reviewReason}
                                  </p>
                                ) : null}
                                {/* Sub-category + up to 3 resolved specs + the paid extras count,
                                    so the board says what the dish is and what it costs extra. */}
                                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                  {m.subCategoryName ? (
                                    <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground">
                                      {m.subCategoryName}
                                    </span>
                                  ) : null}
                                  {specBadges(m).map((spec) => (
                                    <span
                                      key={`${spec.group}:${spec.label}`}
                                      title={spec.group}
                                      className="rounded bg-info-soft px-1.5 py-0.5 text-[9px] font-semibold text-info"
                                    >
                                      {spec.label}
                                    </span>
                                  ))}
                                  {paidAddonCount(m) > 0 ? (
                                    <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground">
                                      +{paidAddonCount(m)} paid add-ons
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                            <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border pt-2.5">
                              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">
                                {/* Stock is the customer-facing fact: a Sold out dish stays
                                    Visible/listed and is refused at checkout. */}
                                <div className="flex items-center gap-1.5">
                                  <Toggle
                                    label={`${m.name} in stock`}
                                    checked={m.inStock !== false}
                                    onChange={(v) => void toggleInStock(m, v)}
                                  />
                                  <span className="text-[11px] font-medium text-muted-foreground">
                                    {m.inStock === false ? "Sold out" : "In stock"}
                                  </span>
                                </div>
                                {/* Visibility is publication: Hidden (DELISTED) leaves the menu
                                    entirely — a different decision from stock. */}
                                {/* Listed / Hidden is publication, not stock — and switching it on
                                    submits the dish for review instead of publishing it (0240). */}
                                <div className="flex items-center gap-1.5">
                                  <Toggle
                                    label={`${m.name} visible`}
                                    checked={m.status === "ACTIVE" || m.status === "PENDING_REVIEW"}
                                    onChange={(v) => void toggleAvailability(m, v)}
                                  />
                                  <span className="text-[11px] font-medium text-muted-foreground">
                                    {m.status === "ACTIVE"
                                      ? "Live"
                                      : m.status === "PENDING_REVIEW"
                                        ? "In review"
                                        : "Hidden"}
                                  </span>
                                </div>
                              </div>
                              <button
                                onClick={() => openEdit(m)}
                                className="shrink-0 text-xs font-semibold text-info"
                              >
                                Edit
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="space-y-3 pb-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-bold">Add-ons</p>
                <p className="text-[11px] text-muted-foreground">
                  Extras customers add to a dish. Create one here or inside a dish drawer.
                </p>
              </div>
            </div>
            {addonsLoading && addons.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-muted-foreground">Loading add-ons…</p>
            ) : addons.length === 0 ? (
              <EmptyState text="No add-ons yet — create one to offer extras like extra cheese or a drink" />
            ) : (
              addonGroups.map(([group, rows]) => (
                <section key={group} className="rounded-xl border border-border">
                  <p className="border-b border-border px-3 py-2 text-xs font-bold">{group}</p>
                  {rows.map((a) => (
                    <div
                      key={a.addonId}
                      className="flex items-center gap-2 border-b border-border px-3 py-2.5 last:border-0"
                    >
                      <VegMark veg={a.isVeg} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{a.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {formatINR(a.pricePaisa)} ·{" "}
                          <span className={cn("rounded px-1 py-0.5 text-[9px] font-bold uppercase", STATUS_PILL[a.status])}>
                            {a.status.replace(/_/g, " ")}
                          </span>
                        </p>
                      </div>
                      <Toggle
                        label={`${a.name} available`}
                        checked={a.status === "ACTIVE"}
                        onChange={(v) => void toggleAddonLive(a, v)}
                      />
                    </div>
                  ))}
                </section>
              ))
            )}
          </div>
        )}
      </div>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? "Edit dish" : "Add dish"}
        // Desktop: a right-hand slide-over so the board (sections, stock, counts) stays visible
        // while a dish is edited. Phones keep the bottom sheet, unchanged.
        side
        footer={
          <div className="flex items-center gap-2">
            {editing &&
              (confirmingDelete ? (
                <div className="flex items-center gap-1.5 rounded-xl border border-brand/40 bg-brand/5 px-2 py-1.5">
                  <span className="text-[11px] font-semibold text-brand">Delete this dish?</span>
                  <button
                    onClick={() => {
                      setConfirmingDelete(false);
                      void removeDish(editing);
                    }}
                    className="rounded-lg bg-brand px-2 py-1 text-[11px] font-semibold text-white"
                  >
                    Delete
                  </button>
                  <button
                    onClick={() => setConfirmingDelete(false)}
                    className="px-1 text-[11px] font-semibold text-muted-foreground"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  aria-label="Delete dish"
                  onClick={() => setConfirmingDelete(true)}
                  className="rounded-xl border border-border bg-card p-3 text-brand"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              ))}
            <button
              disabled={busy}
              onClick={() => void save("DRAFT")}
              className="flex-1 rounded-xl border border-border bg-card px-3 py-3 text-sm font-semibold disabled:opacity-50"
            >
              Save Draft
            </button>
            <button
              disabled={busy}
              onClick={() => void save("PENDING_REVIEW")}
              className="flex-[1.4] rounded-xl bg-foreground px-3 py-3 text-sm font-semibold text-background disabled:opacity-50"
            >
              {busy ? "Saving…" : "Submit for Review"}
            </button>
          </div>
        }
      >
        <div className="pb-2">
          {/* Row 1 — identity: compact photo tile + dish name */}
          <div className="flex items-center gap-3">
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  ingestPhoto(e.dataTransfer.files);
                }}
                aria-label={form.imagePreview ? "Change dish photo" : "Add photo"}
                className="flex h-20 w-20 flex-col items-center justify-center gap-1 overflow-hidden rounded-2xl border border-dashed border-border bg-card text-muted-foreground hover:border-info hover:text-info focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              >
                {form.imagePreview ? (
                  <img src={form.imagePreview} alt="" className="h-full w-full object-cover" />
                ) : (
                  <>
                    <Camera className="h-5 w-5" />
                    <span className="text-[10px] font-semibold">Add photo</span>
                  </>
                )}
              </button>
              {form.imagePreview ? (
                <button
                  type="button"
                  aria-label="Remove photo"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      imageFile: null,
                      imageSize: null,
                      imagePreview: "",
                      imageKey: "",
                    }))
                  }
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-foreground text-background"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Dish name
              </span>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder={namePlaceholder}
                className="w-full rounded-xl border border-border bg-card px-3 py-3 text-base font-semibold outline-none focus:border-info md:text-sm"
              />
            </label>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                ingestPhoto(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {/* Row 2 — decision pair: dietary pills + large price */}
          <div className="mt-3 flex items-end gap-3">
            <div className="min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Dietary
              </span>
              <div className="flex gap-1.5" role="group" aria-label="Dietary type">
                {DIETARY.map((d) => {
                  const active = form.dietaryType === d.value;
                  return (
                    <button
                      key={d.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setForm({ ...form, dietaryType: d.value })}
                      className={cn(
                        "flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs font-semibold transition-colors",
                        active
                          ? "border-foreground bg-foreground text-background"
                          : "border-border bg-card text-muted-foreground hover:bg-muted",
                      )}
                    >
                      <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", d.dot)} />
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="w-28 shrink-0">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Price (₹)
              </span>
              <div className="flex items-center gap-1 rounded-xl border border-border bg-card px-2.5 py-2 focus-within:border-info">
                <span className="text-base font-semibold text-muted-foreground">₹</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  value={form.price}
                  onChange={(e) => setForm({ ...form, price: e.target.value })}
                  placeholder="240"
                  className="w-full min-w-0 bg-transparent text-right text-lg font-bold tabular-nums outline-none"
                />
              </div>
            </label>
          </div>
          {/* 0211: a Pure Veg shop declares its diet on the shop, so a dish that contradicts it
              is a real problem, not a preference — one compact line says so. */}
          {activeStore?.dietaryMode === "VEG" && form.dietaryType !== "VEG" ? (
            <p className="mt-1.5 rounded-lg border border-brand/40 bg-brand-soft px-2.5 py-1.5 text-[11px] font-medium text-brand">
              Pure Veg shop — pick Veg, or change the shop&apos;s diet under Stores.
            </p>
          ) : null}

          {/* Row 3 — one clean category picker */}
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setCategoryPicker(true)}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-left"
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-muted-foreground">
                  Category
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-sm font-semibold",
                    !pickedCategory && "font-normal text-muted-foreground",
                  )}
                >
                  {pickedCategory
                    ? `${pickedSectionName ? `${pickedSectionName} · ` : ""}${pickedCategory.name}`
                    : "Pick a category"}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
            {sections.length > 0 && categoryOptions.length === 0 ? (
              <span className="mt-1 block text-[10px] text-brand">
                No categories are configured yet — ask the superadmin to add one.
              </span>
            ) : null}
            {/* Visual quick-pick: the leaves the seller actually uses, one tap away, so moving a
                dish from Burger to Dosa never needs the search sheet. */}
            {categoryOptions.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(form.sectionId
                  ? categoryOptions.filter((c) => c.group === pickedSectionName)
                  : categoryOptions
                )
                  .slice(0, 12)
                  .map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => pickSubCategory(c.id)}
                      aria-pressed={form.subCategoryId === c.id}
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                        form.subCategoryId === c.id
                          ? "border-foreground bg-foreground text-background"
                          : "border-border bg-card text-muted-foreground hover:bg-muted",
                      )}
                    >
                      {c.name}
                    </button>
                  ))}
                {categoryOptions.length > 12 ? (
                  <button
                    type="button"
                    onClick={() => setCategoryPicker(true)}
                    className="rounded-full border border-dashed border-border px-2.5 py-1 text-[11px] font-semibold text-muted-foreground"
                  >
                    More…
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Row 4 — one compact trigger for Half / Full sizes and paid extras */}
          <button
            type="button"
            onClick={() => setExtrasOpen(true)}
            className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-left"
          >
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-sm font-medium">Add Half / Full or Extras</span>
            </span>
            {extrasSummary ? (
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {extrasSummary}
              </span>
            ) : null}
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          </button>

          {/* Row 5 — More options, collapsed by default; content stays mounted so the
              auto-transliteration keeps filling while hidden. */}
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            aria-controls="dish-more-options"
            className="mt-2 flex w-full items-center justify-between rounded-xl px-1 py-2 text-left text-sm font-semibold text-muted-foreground"
          >
            <span>More options</span>
            <ChevronDown
              className={cn("h-4 w-4 shrink-0 transition-transform", moreOpen && "rotate-180")}
            />
          </button>
          <div id="dish-more-options" className={cn("space-y-1", !moreOpen && "hidden")}>
            <TextField
              label="Description"
              value={form.description}
              onChange={(v) => setForm({ ...form, description: v })}
              placeholder="One-line description (optional)"
            />
            <TextField
              label="MRP / Strike-off price (₹)"
              type="number"
              value={form.mrp}
              onChange={(v) => setForm({ ...form, mrp: v })}
              placeholder="No offer"
            />
            {discountPct > 0 ? (
              <p className="px-1 text-[11px] font-semibold text-success">
                {discountPct}% off shown to customers
              </p>
            ) : null}

            {/* Custom selling hours — follows the shop's hours by default */}
            <div className="py-2">
              <button
                type="button"
                onClick={() => setHoursOpen((v) => !v)}
                aria-expanded={hoursOpen}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-left"
              >
                <span className="text-sm font-medium">
                  {form.availabilitySlots.length === 0
                    ? "Follows shop hours"
                    : `${form.availabilitySlots.length} custom window${
                        form.availabilitySlots.length === 1 ? "" : "s"
                      }`}
                </span>
                <ChevronDown
                  className={cn(
                    "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                    hoursOpen && "rotate-180",
                  )}
                />
              </button>
              {hoursOpen ? (
                <div className="mt-2 rounded-xl border border-border px-3 py-2.5">
                  <AvailabilitySlotsEditor
                    slots={form.availabilitySlots}
                    onChange={(next) => setForm({ ...form, availabilitySlots: next })}
                    storeWindow={
                      activeStore
                        ? { openTime: activeStore.openTime, closeTime: activeStore.closeTime }
                        : undefined
                    }
                    showErrors={false}
                  />
                </div>
              ) : null}
            </div>

            {/* Storefront section (seller-owned, 0233) */}
            <label className="block py-2">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Storefront section
              </span>
              <select
                value={form.storeSectionId}
                onChange={(e) => setForm({ ...form, storeSectionId: e.target.value })}
                className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-[16px] outline-none focus:border-info md:text-sm"
              >
                <option value="">No section</option>
                {storeSections.map((s) => (
                  <option key={s.sectionId} value={s.sectionId}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>

            {/* Extra dietary tags (Jain / Vegan) never block saving */}
            {extraDietOptions.length > 0 ? (
              <div className="py-2">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  Extra dietary tags
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {extraDietOptions.map((option) => {
                    const on = attrSelected.includes(option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggleExtraDiet(option.id)}
                        className={cn(
                          "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                          on
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-card text-muted-foreground hover:bg-muted",
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Cuisine override (defaults to the shop's most-used cuisine) */}
            <label className="block py-2">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Cuisine</span>
              <input
                list="menu-cuisine-options"
                value={form.cuisine}
                onChange={(e) => setForm({ ...form, cuisine: e.target.value })}
                placeholder="e.g. Chettinad"
                className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-[16px] outline-none focus:border-info md:text-sm"
              />
              <datalist id="menu-cuisine-options">
                {CUISINE_SUGGESTIONS.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>

            {/* Filter tags — the remaining taxonomy facet groups, auto-detected silently */}
            {form.subCategoryId ? (
              <div className="py-2">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">Filter tags</span>
                  {visibleSuggestedOptions.size > 0 ? (
                    <span className="shrink-0 rounded-full bg-info-soft px-2 py-0.5 text-[9px] font-semibold text-info">
                      Auto-detected — tap to adjust
                    </span>
                  ) : null}
                </div>
                {selectedSpecs.length > 0 ? (
                  <div className="mb-2 flex flex-wrap items-center gap-1">
                    {selectedSpecs.map(({ group, option }) => (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => toggleAttribute(group, option.id)}
                        title={group.displayName}
                        className="inline-flex items-center gap-1 rounded-full border border-foreground bg-foreground px-2 py-0.5 text-[10px] font-semibold text-background"
                      >
                        {option.label}
                        <X className="h-2.5 w-2.5" />
                      </button>
                    ))}
                  </div>
                ) : null}
                {attrLoading ? (
                  <p className="text-[11px] text-muted-foreground">Loading tags…</p>
                ) : visibleAttrGroups.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    {extraDietOptions.length > 0
                      ? "No other filter tags for this category."
                      : "No filter tags are defined for this category yet."}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {visibleAttrGroups.map((group) => (
                      <AttributeGroupPicker
                        key={group.id}
                        group={group}
                        selected={attrSelected}
                        suggested={visibleSuggestedOptions}
                        onToggle={toggleAttribute}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {/* Edit translations — mounted while collapsed so auto-fill keeps running */}
            <div className="py-2">
              <button
                type="button"
                onClick={() => setTranslationsOpen((v) => !v)}
                aria-expanded={translationsOpen}
                className="flex w-full items-center justify-between rounded-xl border border-border bg-card px-3 py-2.5 text-left"
              >
                <span className="text-sm font-medium">Edit translations</span>
                <ChevronDown
                  className={cn(
                    "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                    translationsOpen && "rotate-180",
                  )}
                />
              </button>
              <div className={cn("pt-1", !translationsOpen && "hidden")}>
                <AutoTransliterateFields
                  baseId="dish-name"
                  label="Dish name"
                  english={form.name}
                  maxLength={200}
                  value={{
                    nameTa: form.nameTa,
                    nameKn: form.nameKn,
                    nameHi: form.nameHi,
                    nameMl: form.nameMl,
                  }}
                  onChange={(language, v) =>
                    setForm((current) => ({
                      ...current,
                      ...(language === "ta"
                        ? { nameTa: v }
                        : language === "kn"
                          ? { nameKn: v }
                          : language === "hi"
                            ? { nameHi: v }
                            : { nameMl: v }),
                    }))
                  }
                />
                <TextField
                  label="Tamil description"
                  value={form.descriptionTa}
                  lang="ta"
                  placeholder="தமிழில் விவரம்"
                  onChange={(v) => setForm({ ...form, descriptionTa: v })}
                />
              </div>
            </div>
          </div>
        </div>
      </Sheet>

      <DishExtrasSheet
        open={extrasOpen}
        onClose={() => setExtrasOpen(false)}
        subCategoryId={form.subCategoryId}
        isVegDish={form.dietaryType === "VEG"}
        variants={form.variantGroups}
        modifiers={form.modifierGroups}
        onOptionsChange={(kind, list) =>
          setForm((f) =>
            kind === "variants" ? { ...f, variantGroups: list } : { ...f, modifierGroups: list },
          )
        }
        addons={addons}
        addonsLoading={addonsLoading}
        selectedAddons={selectedAddons}
        onSelectedAddonsChange={setSelectedAddons}
        newAddon={newAddon}
        onNewAddonChange={setNewAddon}
        creatingAddon={creatingAddon}
        onCreateAddon={() => void createNewAddon()}
      />

      <CategoryPicker
        open={categoryPicker}
        onClose={() => setCategoryPicker(false)}
        title="Category"
        value={form.subCategoryId}
        options={categoryOptions}
        placeholder="Search categories"
        emptyText="No category matches that search."
        emptyNote="No categories are configured yet — ask the superadmin to add one."
        onChange={(id) => pickSubCategory(id)}
      />

      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Status">
        {STATUSES.map((option) => (
          <button
            key={option}
            onClick={() => {
              setStatus(option);
              setFiltersOpen(false);
            }}
            className="flex w-full items-center justify-between border-b border-border py-3 text-left text-sm last:border-0"
          >
            {option.replace(/_/g, " ")}
            {status === option && <X className="h-4 w-4" />}
          </button>
        ))}
      </Sheet>

      {/* Bottom-right category jump: the board's one floating control. It sits above the 4-tab bar
          (and clear of the 15rem desktop sidebar) and opens a bottom sheet instead of a chip rail. */}
      {tab === "dishes" ? (
        <button
          type="button"
          onClick={() => setJumpOpen(true)}
          aria-label="Jump to a menu category"
          className="fixed right-4 bottom-[calc(var(--seller-nav-gap)+var(--seller-nav-h)+0.75rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-1.5 rounded-full bg-foreground px-3.5 py-2.5 text-xs font-semibold text-background md:right-8 md:bottom-6"
        >
          <ListFilter className="h-4 w-4" />
          Menu
          {activeSectionName ? (
            <span className="max-w-24 truncate rounded-full bg-background/20 px-1.5 py-0.5 text-[10px]">
              {activeSectionName}
            </span>
          ) : null}
        </button>
      ) : null}

      <Sheet open={jumpOpen} onClose={() => setJumpOpen(false)} title="Jump to Menu Category">
        <div>
          <button
            type="button"
            onClick={() => {
              setSectionFilter("ALL");
              setJumpOpen(false);
              window.setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 60);
            }}
            aria-pressed={sectionFilter === "ALL"}
            className={cn(
              "flex w-full items-center justify-between gap-2 border-b border-border py-3 text-left",
              sectionFilter === "ALL" && "font-semibold",
            )}
          >
            <span>All items</span>
            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
              {scopedMenus.length}
            </span>
          </button>

          {sections.map((s) => (
            <div key={s.id} className="border-b border-border last:border-0">
              <button
                type="button"
                onClick={() => jumpTo(`menu-section-${s.id}`, s.id)}
                aria-pressed={sectionFilter === s.id}
                className="flex w-full items-center justify-between gap-2 py-2.5 text-left"
              >
                <span
                  className={cn("truncate text-sm", sectionFilter === s.id && "font-semibold")}
                >
                  {s.name}
                </span>
                <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  {sectionCounts.get(s.id) ?? 0}
                </span>
              </button>
              {subCategoriesFor(s.id).length > 0 ? (
                <div className="pb-2 pl-3">
                  {subCategoriesFor(s.id).map((leaf) => (
                    <button
                      key={leaf.id}
                      type="button"
                      onClick={() => jumpTo(`menu-sub-${leaf.id}`, s.id)}
                      className="flex w-full items-center justify-between gap-2 py-1.5 text-left"
                    >
                      <span className="truncate text-[12px] text-muted-foreground">
                        {leaf.name}
                      </span>
                      <span className="shrink-0 text-[10px] font-semibold text-muted-foreground">
                        {leafCounts.get(leaf.id) ?? 0}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}

          {sections.length === 0 ? (
            <p className="py-3 text-[12px] text-muted-foreground">
              No menu sections are configured yet — ask the superadmin to add a sub-category.
            </p>
          ) : null}
        </div>
      </Sheet>

      <SquareImageCropModal
        file={pendingPhoto}
        onCancel={() => setPendingPhoto(null)}
        onConfirm={acceptCroppedPhoto}
      />
    </>
  );
}

// 0232: a seller whose phone is unverified or whose agreements are unsigned cannot add or edit a
// dish — the gateway refuses the write with 403 setup_incomplete, and this gate says why first. A
// missing licence or document never blocks a dish.
function SellerMenusGated() {
  return (
    <ShopSetupGate kind="dish">
      <SellerMenus />
    </ShopSetupGate>
  );
}

export default SellerMenusGated;
