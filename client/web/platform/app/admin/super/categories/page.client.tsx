"use client";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ChevronRight,
  LayoutGrid,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Tags,
  Trash2,
} from "lucide-react";
import { CategoryRailImageField } from "@/components/categories/CategoryRailImageField";
import { CategoryRailLayoutCard } from "@/components/categories/CategoryRailLayoutCard";
import { PageHeader } from "@/components/patterns/PageHeader";
import { SectionCard } from "@/components/patterns/SectionCard";
import { DataShell, EmptyState } from "@/components/patterns/DataState";
import { StatusPill } from "@/components/patterns/Pills";
import { FilterChip } from "@/components/patterns/FilterChip";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import {
  createCategory,
  deleteCategory,
  listCategories,
  listDeletedCategories,
  purgeCategory,
  restoreCategory,
  setCategoryActive,
  updateCategory,
} from "@/lib/api";
import { ApiError } from "@/lib/api/http";
import type {
  CategoryApp,
  CategoryHeader,
  CategoryInput,
  CategoryRow,
  GSTRateCategory,
  SubCategoryInput,
} from "@/lib/api";
import { useGSTRateCategories } from "@/lib/api/hooks";
import { tamilFieldError } from "@/lib/tamil";
import { LANGUAGE_PLACEHOLDER, localizedFieldError } from "@/lib/translationFields";
import { namePatch, TranslatedFields } from "@/components/admin/TranslatedFields";
import { cn } from "@/lib/utils";
import { AttributeManagerSheet } from "./attribute-manager";

const FOOD_GST_PCT = 5;
const PAGE_SIZE = 25;
const NO_PARENT = "__none__";

const TABS = ["MART", "FOOD", "PHARMA"] as const;
type Tab = (typeof TABS)[number];

const APP_LABEL: Record<CategoryApp, string> = {
  MART: "Mart",
  FOOD: "Food",
  PHARMA: "Pharma",
  MAIN_APP_HEADER: "Main app header",
};

type ViewMode = "tree" | "flat";
/** Which level the sheet is editing: a top-level category (container or standalone leaf) or a sub-category. */
type SheetMode = "root" | "sub";
type StatusFilter = "ALL" | "ACTIVE" | "INACTIVE";

function isCategoryApp(value: string): value is CategoryApp {
  return value === "MART" || value === "FOOD" || value === "PHARMA" || value === "MAIN_APP_HEADER";
}

/** GST cell: the percentage plus the slab name, so a rate is never shown without its basis. */
function GstCell({ row }: { row: CategoryRow }) {
  if (row.app === "FOOD") {
    return (
      <span className="text-[12px]">
        <span className="num font-medium">{FOOD_GST_PCT}%</span>
        <span className="block text-[11px] text-muted-foreground">Fixed</span>
      </span>
    );
  }
  if (row.gstRatePct === undefined) {
    return <span className="text-[12px] text-muted-foreground">—</span>;
  }
  return (
    <span className="text-[12px]">
      <span className="num font-medium">{row.gstRatePct}%</span>
      {row.gstRateCategoryName ? (
        <span className="block text-[11px] text-muted-foreground">{row.gstRateCategoryName}</span>
      ) : null}
    </span>
  );
}

/**
 * Pack vocabulary chips for a leaf. Only what the admin actually configured is shown — an empty
 * list renders a dash instead of a seed-shaped placeholder.
 */
function SpecsCell({ row }: { row: CategoryRow }) {
  const units = row.allowedUnits?.length ?? 0;
  const sizes = row.packSizeSpecs?.length ?? 0;
  if (units === 0 && sizes === 0) {
    return <span className="text-[12px] text-muted-foreground">—</span>;
  }
  const parts: string[] = [];
  if (units > 0) parts.push(`${units} unit${units === 1 ? "" : "s"}`);
  if (sizes > 0) parts.push(`${sizes} size${sizes === 1 ? "" : "s"}`);
  return (
    <span className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground">
      {parts.join(" · ")}
    </span>
  );
}

/** One inline sub-category row being edited in the sheet. */
interface SubRow {
  /** Stable local key (not the server id). */
  key: string;
  id?: string;
  name: string;
  /** Mandatory Tamil name (0107) — every child is a customer-facing drill-in label. */
  nameTa: string;
  /** Kannada / Hindi / Malayalam name (0214). Blank = the gateway spells it from `name`. */
  nameKn: string;
  nameHi: string;
  nameMl: string;
  gstRateCategoryId: string;
  /** Comma-separated net units this leaf may be sold in (`0186`), e.g. "g, kg, Pcs". */
  units: string;
  /** Comma-separated quick-pick size chips (`0186`), e.g. "500g, 1 kg, 6 Pcs". */
  sizes: string;
  /** The child's own stored visibility. Never re-derived: a parent save must not re-activate it. */
  isActive: boolean;
}

let subRowSeq = 0;
function newSubRow(name = "", gstRateCategoryId = ""): SubRow {
  subRowSeq += 1;
  return {
    key: `sub-${subRowSeq}`,
    name,
    nameTa: "",
    nameKn: "",
    nameHi: "",
    nameMl: "",
    gstRateCategoryId,
    units: "",
    sizes: "",
    isActive: true,
  };
}

/** Split a comma/newline-separated pack list into trimmed, non-empty entries. */
function splitPackList(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

/** Required Tamil copy: blank is blocked here (tamilFieldError only checks script + length). */
function requiredTamilError(value: string, maxLength: number, label: string): string | null {
  if (!value.trim()) return `${label} is required.`;
  return tamilFieldError(value, maxLength, label);
}

export function CategoriesPage() {
  const [tab, setTab] = useState<Tab>("MART");
  const [view, setView] = useState<ViewMode>("tree");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [flatPage, setFlatPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const [rows, setRows] = useState<CategoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Trash (0136): soft-deleted rows, restorable for 7 days. The trash tab replaces the taxonomy
  // workspace; row selection there drives the bulk "delete forever".
  const [showTrash, setShowTrash] = useState(false);
  const [trashed, setTrashed] = useState<CategoryRow[]>([]);
  const [trashLoading, setTrashLoading] = useState(true);
  const [trashError, setTrashError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmPurge, setConfirmPurge] = useState(false);

  const [railSettingsOpen, setRailSettingsOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<CategoryRow | null>(null);
  const [deleting, setDeleting] = useState<CategoryRow | null>(null);
  // Facet tags live on a leaf sub-category and are managed in their own sheet (Category Tree vs.
  // Facets split) so the category form itself stays about navigation + GST.
  const [tagging, setTagging] = useState<CategoryRow | null>(null);
  // Why the row is being deleted — kept with the trashed row for the next operator.
  const [deleteReason, setDeleteReason] = useState("");
  // Where a delete moves the listings that live in the deleted subtree. Mandatory as soon as the
  // subtree owns any listing, and always at the same tree level as the category being deleted.
  const [deleteTarget, setDeleteTarget] = useState("");

  const { items: gstRates, loading: gstLoading, error: gstError } = useGSTRateCategories();

  const [formMode, setFormMode] = useState<SheetMode>("root");
  // True only when the sheet was opened from a parent row's "+ Sub": the level and parent are pinned.
  const [formParentLocked, setFormParentLocked] = useState(false);
  const [formApp, setFormApp] = useState<CategoryApp>("MART");
  const [formParentId, setFormParentId] = useState("");
  const [formName, setFormName] = useState("");
  // Optional Tamil name (0107). Tamil letters only; blank = not translated.
  const [formNameTa, setFormNameTa] = useState("");
  // The other three translated names (0214). Blank = the gateway spells it from the English name.
  const [formNameKn, setFormNameKn] = useState("");
  const [formNameHi, setFormNameHi] = useState("");
  const [formNameMl, setFormNameMl] = useState("");
  const [formIconUrl, setFormIconUrl] = useState("");
  // Cropped square tile art for the sub-app category rail (0167). Empty = draw the icon instead.
  const [formRailImageUrl, setFormRailImageUrl] = useState("");
  const [railImageBusy, setRailImageBusy] = useState(false);
  const [formSearchQuery, setFormSearchQuery] = useState("");
  const [formSortOrder, setFormSortOrder] = useState("0");
  const [formActive, setFormActive] = useState(true);
  // Curated onto the shared main app header (0115). FOOD is not eligible.
  const [formHomeRail, setFormHomeRail] = useState(false);
  // Pack vocabulary of this node itself (0186) — comma-separated in the form.
  const [formUnits, setFormUnits] = useState("");
  const [formSizes, setFormSizes] = useState("");
  // Mandatory GST pick (0118). FOOD is pinned to 5% and the picker is disabled.
  const [formGstId, setFormGstId] = useState("");
  // Inline sub-categories, each with its own mandatory GST pick (Option B).
  const [formSubs, setFormSubs] = useState<SubRow[]>([]);

  const gstById = useMemo(() => {
    const map = new Map<string, GSTRateCategory>();
    for (const g of gstRates) map.set(g.id, g);
    return map;
  }, [gstRates]);

  const gstForApp = useCallback(
    (app: CategoryApp) =>
      app === "MAIN_APP_HEADER"
        ? // Main app header pools Mart + Pharma products, so its GST pick-list combines both sectors' active slabs.
          gstRates.filter((g) => g.isActive && (g.sector === "MART" || g.sector === "PHARMA"))
        : gstRates.filter((g) => g.isActive && g.sector === app),
    [gstRates],
  );

  const foodSlab = useMemo(
    () => gstRates.find((g) => g.isActive && g.sector === "FOOD" && g.gstRatePct === FOOD_GST_PCT),
    [gstRates],
  );

  // One read for the whole taxonomy: app-tab counts and the parent picker need every pool at once.
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await listCategories("ALL"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the category taxonomy.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTrash = useCallback(async () => {
    setTrashLoading(true);
    setTrashError(null);
    try {
      const items = await listDeletedCategories(tab);
      setTrashed(items);
      // Drop selections whose row was purged or restored elsewhere.
      setSelected((prev) => {
        const live = new Set(items.map((r) => r.id));
        const next = new Set([...prev].filter((id) => live.has(id)));
        return next.size === prev.size ? prev : next;
      });
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : "Could not load deleted categories.");
    } finally {
      setTrashLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  // Filters reset the flat list to its first page and close every expander on a new app.
  useEffect(() => {
    setFlatPage(1);
  }, [tab, view, query, status]);

  useEffect(() => {
    setExpanded(new Set());
  }, [tab]);

  /** Keep the GST pick valid for the chosen app (a slab from another sector is never submittable). */
  const gstFor = useCallback(
    (app: CategoryApp, current: string) => {
      const options = gstForApp(app);
      if (options.some((g) => g.id === current)) return current;
      if (app === "FOOD") return foodSlab?.id ?? "";
      return options[0]?.id ?? "";
    },
    [gstForApp, foodSlab],
  );

  function resetForm() {
    setFormMode("root");
    setFormParentLocked(false);
    setFormApp("MART");
    setFormParentId("");
    setFormName("");
    setFormNameTa("");
    setFormNameKn("");
    setFormNameHi("");
    setFormNameMl("");
    setFormIconUrl("");
    setFormRailImageUrl("");
    setFormSearchQuery("");
    setFormSortOrder("0");
    setFormActive(true);
    setFormHomeRail(false);
    setFormUnits("");
    setFormSizes("");
    setFormGstId("");
    setFormSubs([]);
  }

  function openCreate() {
    resetForm();
    setCreating(true);
    setEditing(null);
  }

  function openEdit(row: CategoryRow) {
    const app: CategoryApp = isCategoryApp(row.app) ? row.app : "MART";
    const isChild = row.parentId !== null;
    setFormMode(isChild ? "sub" : "root");
    setFormParentLocked(false);
    setFormApp(app);
    setFormParentId(row.parentId ?? "");
    setFormName(row.name);
    setFormNameTa(row.nameTa ?? "");
    setFormNameKn(row.nameKn ?? "");
    setFormNameHi(row.nameHi ?? "");
    setFormNameMl(row.nameMl ?? "");
    setFormIconUrl(row.iconUrl ?? "");
    setFormRailImageUrl(row.railImageUrl ?? "");
    setFormSearchQuery(row.searchQuery ?? "");
    setFormSortOrder(String(row.sortOrder));
    setFormActive(row.isActive);
    // FOOD rows cannot carry the shared header (the server rejects them); never prefill a disabled
    // switch as checked, which would post a value the gateway would 400.
    setFormHomeRail(
      row.app !== "FOOD" &&
        row.app !== "MAIN_APP_HEADER" &&
        (row.headerLabels?.includes("MAIN_APP_HEADER") ?? row.showOnHomeRail),
    );
    setFormUnits((row.allowedUnits ?? []).join(", "));
    setFormSizes((row.packSizeSpecs ?? []).join(", "));
    setFormGstId(row.gstRateCategoryId ?? "");
    // Children keep their stored visibility; saving the parent must not silently re-activate any.
    // A sub-category form never loads (or posts) its parent's child set.
    setFormSubs(
      isChild
        ? []
        : rows
            .filter((r) => r.parentId === row.id)
        .map((r) => ({
          key: `edit-${r.id}`,
          id: r.id,
          name: r.name,
          nameTa: r.nameTa ?? "",
          nameKn: r.nameKn ?? "",
          nameHi: r.nameHi ?? "",
          nameMl: r.nameMl ?? "",
          gstRateCategoryId: r.gstRateCategoryId ?? "",
          units: (r.allowedUnits ?? []).join(", "),
          sizes: (r.packSizeSpecs ?? []).join(", "),
          isActive: r.isActive,
        })),
    );
    setEditing(row);
    setCreating(false);
  }

  /**
   * "+ Sub" on a parent row: a clean sub-category form pinned to that parent. It posts a new node of
   * its own, so the parent's own fields and its other children are never rewritten.
   */
  function openSubCreate(parent: CategoryRow) {
    const app: CategoryApp = isCategoryApp(parent.app) ? parent.app : "MART";
    const existingSiblings = rows.filter((r) => r.parentId === parent.id).length;
    resetForm();
    setFormMode("sub");
    setFormParentLocked(true);
    setFormApp(app);
    setFormParentId(parent.id);
    // Lands after the siblings that already exist, matching how the drill-in orders them.
    setFormSortOrder(String(existingSiblings));
    setFormGstId(gstFor(app, ""));
    setCreating(true);
    setEditing(null);
    setExpanded((prev) => new Set(prev).add(parent.id));
  }

  function closeSheet() {
    setCreating(false);
    setEditing(null);
  }

  function changeApp(next: CategoryApp) {
    setFormApp(next);
    // Children belong to their parent's pool; a parent picked from another app would be invalid.
    setFormParentId("");
    if (next === "FOOD" || next === "MAIN_APP_HEADER") setFormHomeRail(false);
    setFormGstId((current) => gstFor(next, current));
    setFormSubs((subs) =>
      subs.map((s) => ({ ...s, gstRateCategoryId: gstFor(next, s.gstRateCategoryId) })),
    );
  }

  /** Switching level in the create sheet drops a parent that no longer applies. */
  function changeMode(next: SheetMode) {
    if (next === formMode) return;
    setFormMode(next);
    if (next === "root") {
      setFormParentId("");
      setFormHomeRail(false);
    }
  }

  function addSub() {
    setFormSubs((subs) => [...subs, newSubRow("", gstFor(formApp, ""))]);
  }

  function updateSub(key: string, patch: Partial<SubRow>) {
    setFormSubs((subs) => subs.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function removeSub(key: string) {
    setFormSubs((subs) => subs.filter((s) => s.key !== key));
  }

  async function save() {
    if (!formName.trim()) {
      toast.error("Category name is required.");
      return;
    }
    const nameTaError = requiredTamilError(formNameTa, 120, "Tamil name");
    if (nameTaError) {
      toast.error("Check the Tamil name", { description: nameTaError });
      return;
    }
    if (isSubMode && !formParentId) {
      toast.error("Pick the parent category.");
      return;
    }
    if (!isSubMode && formHomeRail && formApp === "FOOD") {
      toast.error("Food categories cannot be on the home rail.");
      return;
    }
    // GST is a leaf attribute: only a sub-category carries a slab.
    if (isSubMode && formApp !== "FOOD" && !formGstId) {
      toast.error("Pick a GST rate for this category.");
      return;
    }
    // A top-level category is a container, not a product target: it always needs a leaf. Create
    // always requires one; an edit cannot strand the root by removing the children it already has.
    if (!isSubMode && formSubs.length === 0) {
      const existingChildren = editing
        ? rows.filter((r) => r.parentId === editing.id).length
        : 0;
      if (!editing || existingChildren > 0) {
        toast.error("Add at least one sub-category.", {
          description:
            "A top-level category only holds identity and its leaves — products are filed under a sub-category.",
        });
        return;
      }
    }
    // Names are unique among siblings (lower-cased) under the same app and parent — the same rule
    // the gateway enforces, checked here so the operator sees it before the round trip.
    const siblings = rows.filter(
      (rr) =>
        rr.app === formApp &&
        rr.parentId === (isSubMode ? formParentId : null) &&
        (!editing || rr.id !== editing.id),
    );
    const clash = siblings.find(
      (rr) => rr.name.trim().toLowerCase() === formName.trim().toLowerCase(),
    );
    if (clash) {
      toast.error("That name is already used here", {
        description: `\u201c${clash.name}\u201d is another ${isSubMode ? "sub-category" : "category"} under the same parent.`,
      });
      return;
    }
    if (!isSubMode) {
      if (formSubs.some((s) => !s.name.trim())) {
        toast.error("Every sub-category needs a name.");
        return;
      }
      const seenSubNames = new Set<string>();
      const repeatedSubName = formSubs.find((s) => {
        const key = s.name.trim().toLowerCase();
        if (seenSubNames.has(key)) return true;
        seenSubNames.add(key);
        return false;
      });
      if (repeatedSubName) {
        toast.error("Two sub-categories share the same name.", {
          description: `\u201c${repeatedSubName.name.trim()}\u201d appears more than once.`,
        });
        return;
      }
      const missingTaName = formSubs.find((s) => requiredTamilError(s.nameTa, 120, "Tamil name"));
      if (missingTaName) {
        toast.error("Every sub-category needs a Tamil name.", {
          description: requiredTamilError(missingTaName.nameTa, 120, "Tamil name") ?? undefined,
        });
        return;
      }
      if (formApp !== "FOOD" && formSubs.some((s) => !s.gstRateCategoryId)) {
        toast.error("Every sub-category needs a GST rate.");
        return;
      }
    }
    const subCategories: SubCategoryInput[] = formSubs.map((s, index) => ({
      ...(s.id ? { id: s.id } : {}),
      app: formApp,
      name: s.name.trim(),
      nameTa: s.nameTa.trim(),
      // Only the languages that were typed: a blank one is spelled by the gateway from `name`.
      ...(s.nameKn.trim() ? { nameKn: s.nameKn.trim() } : {}),
      ...(s.nameHi.trim() ? { nameHi: s.nameHi.trim() } : {}),
      ...(s.nameMl.trim() ? { nameMl: s.nameMl.trim() } : {}),
      gstRateCategoryId: s.gstRateCategoryId,
      sortOrder: index,
      // Echo each child's stored visibility: an untouched toggle is a no-op server-side.
      isActive: s.isActive,
      // Sent on every save: the row was seeded from the stored lists, so echoing it back is a no-op
      // unless the admin changed the text (0186).
      allowedUnits: splitPackList(s.units),
      packSizeSpecs: splitPackList(s.sizes),
    }));
    // The primary app label is always present; MAIN_APP_HEADER is the shared main app header list.
    // A header-only row is its own primary label, so it never carries an extra shared label. A
    // sub-category keeps the shared label it already had: the rail is curated per row, not per form.
    const keepsSharedHeader =
      isSubMode &&
      formApp !== "FOOD" &&
      formApp !== "MAIN_APP_HEADER" &&
      (editing?.headerLabels?.includes("MAIN_APP_HEADER") ?? editing?.showOnHomeRail ?? false);
    const headerLabels: CategoryHeader[] =
      !isSubMode && formApp === "MAIN_APP_HEADER"
        ? ["MAIN_APP_HEADER"]
        : !isSubMode && formHomeRail
          ? [formApp, "MAIN_APP_HEADER"]
          : keepsSharedHeader
            ? [formApp, "MAIN_APP_HEADER"]
            : [formApp];
    // Identity + children at the top level; the leaf fields (GST, pack vocabulary, vendor search
    // query) exist only on a sub-category. A container never carries them.
    const input: CategoryInput = {
      app: formApp,
      name: formName.trim(),
      nameTa: formNameTa.trim(),
      // Only the languages that were typed: a blank one is spelled by the gateway from `name`.
      ...(formNameKn.trim() ? { nameKn: formNameKn.trim() } : {}),
      ...(formNameHi.trim() ? { nameHi: formNameHi.trim() } : {}),
      ...(formNameMl.trim() ? { nameMl: formNameMl.trim() } : {}),
      sortOrder: Number.isFinite(Number(formSortOrder)) ? Number(formSortOrder) : 0,
      isActive: formActive,
      headerLabels,
      showOnHomeRail: headerLabels.includes("MAIN_APP_HEADER"),
      // Always sent: "" is the explicit "top-level category" pick of a root-mode save.
      parentId: isSubMode ? formParentId : "",
      ...(isSubMode && formApp !== "FOOD" ? { gstRateCategoryId: formGstId } : {}),
      ...(isSubMode
        ? { allowedUnits: splitPackList(formUnits), packSizeSpecs: splitPackList(formSizes) }
        : {}),
      // A sub-category save never carries a child set: it must not rewrite the parent's other rows.
      ...(isSubMode ? {} : { subCategories }),
      ...(!isSubMode && formIconUrl.trim() ? { iconUrl: formIconUrl.trim() } : {}),
      // Always sent in root mode: "" clears the tile back to the icon fallback.
      ...(isSubMode ? {} : { railImageUrl: formRailImageUrl.trim() }),
      ...(isSubMode && formSearchQuery.trim() ? { searchQuery: formSearchQuery.trim() } : {}),
    };
    setBusy(true);
    try {
      if (editing) {
        await updateCategory(editing.id, input);
        toast.success("Category updated");
      } else {
        await createCategory(input);
        toast.success(isSubMode ? "Sub-category created" : "Category created");
      }
      closeSheet();
      void load();
    } catch (err) {
      toast.error("Could not save the category", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    const impact = deleteImpact(deleting);
    if ((impact.products > 0 || impact.dishes > 0) && !deleteTarget) {
      toast.error("Pick a category to move the listings and dishes to");
      return;
    }
    setBusy(true);
    try {
      const result = await deleteCategory(
        deleting.id,
        deleteTarget || undefined,
        deleteReason.trim() || undefined,
      );
      toast.success(`Moved ${deleting.name} to Deleted`, {
        description:
          result.movedProducts > 0 || (result.movedDishes ?? 0) > 0
            ? `${result.movedProducts} listing${result.movedProducts === 1 ? "" : "s"} and ${
                result.movedDishes ?? 0
              } dish${(result.movedDishes ?? 0) === 1 ? "" : "es"} moved to ${
                result.targetName ?? "the chosen category"
              }. Restorable for 7 days.`
            : "Restorable for 7 days, then removed permanently.",
      });
      setDeleting(null);
      setDeleteTarget("");
      setDeleteReason("");
      void load();
      void loadTrash();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      if (code === "move_required") {
        toast.error("Move the listings first", {
          description: "Pick another category to receive them, then delete.",
        });
      } else if (code === "invalid_move_target") {
        toast.error("That category can't receive them", {
          description: "Pick a live category at the same level in this app.",
        });
      } else {
        toast.error("Could not delete the category", {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  /** Flip the plain Active/Inactive flag — a hide, never a delete. */
  async function toggleActive(row: CategoryRow) {
    const next = !row.isActive;
    try {
      const saved = await setCategoryActive(row.id, next);
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...saved } : r)));
      toast.success(next ? `${row.name} activated` : `${row.name} deactivated`, {
        description:
          !next && rows.some((r) => r.parentId === row.id)
            ? "Its sub-categories are hidden with it; each keeps its own Active setting."
            : undefined,
      });
    } catch (err) {
      toast.error("Could not update the category", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  async function restoreRow(row: CategoryRow) {
    try {
      await restoreCategory(row.id);
      setTrashed((prev) => prev.filter((r) => r.id !== row.id));
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
      toast.success(`${row.name} restored`, {
        description: "It is deactivated — activate it when it should appear in the apps.",
      });
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.code === "trash_expired") {
        setTrashed((prev) => prev.filter((r) => r.id !== row.id));
      }
      toast.error("Could not restore the category", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  }

  /** Permanently delete every selected trashed subtree (bulk "delete forever"). */
  async function purgeSelected() {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const results = await Promise.allSettled(ids.map((id) => purgeCategory(id)));
      const failed = results.filter((r) => r.status === "rejected").length;
      const removed = ids.length - failed;
      setConfirmPurge(false);
      setSelected(new Set());
      void loadTrash();
      if (failed === 0) {
        toast.success(`Deleted ${removed} categor${removed === 1 ? "y" : "ies"} permanently`);
      } else {
        toast.error("Some categories could not be deleted", {
          description: `${removed} removed, ${failed} still referenced by a listing, store or menu — delete those references first.`,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const parentName = (id: string | null) =>
    id ? (rows.find((r) => r.id === id)?.name ?? id) : "—";
  const sheetOpen = creating || Boolean(editing);

  /** Every node under `rootId`, inclusive — the same subtree the gateway hides on delete. */
  const subtreeOf = useCallback(
    (rootId: string): CategoryRow[] => {
      const byParent = new Map<string, CategoryRow[]>();
      for (const r of rows) {
        if (!r.parentId) continue;
        const bucket = byParent.get(r.parentId);
        if (bucket) bucket.push(r);
        else byParent.set(r.parentId, [r]);
      }
      const out: CategoryRow[] = [];
      const walk = (id: string) => {
        const self = rows.find((r) => r.id === id);
        if (self) out.push(self);
        for (const child of byParent.get(id) ?? []) walk(child.id);
      };
      walk(rootId);
      return out;
    },
    [rows],
  );

  /**
   * How much a delete would touch. Listings and Food dishes are counted over the whole subtree
   * because hiding a parent hides its children too, so both have to move with it.
   */
  const deleteImpact = useCallback(
    (row: CategoryRow) => {
      const sub = subtreeOf(row.id);
      const products = sub.reduce((sum, r) => sum + (r.productCount ?? 0), 0);
      const dishes = sub.reduce((sum, r) => sum + (r.dishCount ?? 0), 0);
      return { products, dishes, categories: sub.length };
    },
    [subtreeOf],
  );

  /**
   * Valid move targets: live categories of the same app at the same tree level (top-level→top-level,
   * child→child), never the node being deleted or anything inside its subtree. Cross-level targets
   * are excluded here so the picker can't offer something the gateway would reject.
   */
  const moveTargets = useCallback(
    (row: CategoryRow): CategoryRow[] => {
      const excluded = new Set(subtreeOf(row.id).map((r) => r.id));
      const isTop = row.parentId === null;
      return rows
        .filter(
          (r) =>
            r.id !== row.id &&
            !excluded.has(r.id) &&
            r.isActive &&
            r.app === row.app &&
            (r.parentId === null) === isTop,
        )
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    [rows, subtreeOf],
  );

  function askDelete(row: CategoryRow) {
    setDeleting(row);
    setDeleteTarget("");
    setDeleteReason("");
  }

  const appCounts = useMemo(() => {
    const counts: Record<Tab, number> = { MART: 0, FOOD: 0, PHARMA: 0 };
    for (const r of rows) {
      // Legacy header-pool rows (no longer creatable) stay reachable under Mart, the default pool.
      if (r.app === "MAIN_APP_HEADER") counts.MART += 1;
      else if (r.app === "MART" || r.app === "FOOD" || r.app === "PHARMA") counts[r.app] += 1;
    }
    return counts;
  }, [rows]);

  const appRows = useMemo(
    () =>
      rows.filter(
        (r) => r.app === tab || (tab === "MART" && r.app === "MAIN_APP_HEADER"),
      ),
    [rows, tab],
  );

  const childrenOf = useCallback(
    (id: string) => appRows.filter((r) => r.parentId === id),
    [appRows],
  );

  const matchesQuery = useCallback(
    (row: CategoryRow) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return [row.name, row.nameTa ?? "", row.slug].some((v) => v.toLowerCase().includes(q));
    },
    [query],
  );

  const matchesStatus = useCallback(
    (row: CategoryRow) =>
      status === "ALL" || (status === "ACTIVE" ? row.isActive : !row.isActive),
    [status],
  );

  /** Parent rows plus the children that survive search + status; a parent shows when either does. */
  const treeRows = useMemo(() => {
    const parents = appRows.filter((r) => r.parentId === null);
    return parents
      .map((parent) => {
        const kids = childrenOf(parent.id).filter(
          (k) => matchesQuery(k) && matchesStatus(k),
        );
        const self = matchesQuery(parent) && matchesStatus(parent);
        return { parent, kids, show: self || kids.length > 0 };
      })
      .filter((v) => v.show);
  }, [appRows, childrenOf, matchesQuery, matchesStatus]);

  const flatRows = useMemo(
    () =>
      appRows
        .filter((r) => r.parentId !== null && matchesQuery(r) && matchesStatus(r))
        .sort((a, b) =>
          (a.parentId ?? "").localeCompare(b.parentId ?? "") ||
          a.sortOrder - b.sortOrder ||
          a.name.localeCompare(b.name),
        ),
    [appRows, matchesQuery, matchesStatus],
  );

  const pageCount = Math.max(1, Math.ceil(flatRows.length / PAGE_SIZE));
  const currentPage = Math.min(flatPage, pageCount);
  const pagedRows = flatRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const isSubMode = formMode === "sub";
  const parentRow = formParentId ? rows.find((rr) => rr.id === formParentId) : undefined;

  // Parents: ACTIVE top-level roots of the selected app only. The taxonomy is strict two levels, so a
  // sub-category is never offered as a parent and a third level cannot be created here.
  const parentOptions = useMemo(
    () =>
      rows
        .filter((rr) => rr.app === formApp && rr.parentId === null && rr.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [rows, formApp],
  );

  const appSelectOptions = useMemo(() => {
    const options: CategoryApp[] = ["MART", "FOOD", "PHARMA"];
    // Keep a legacy header-pool row editable without offering the pool for new rows.
    if (formApp === "MAIN_APP_HEADER") options.push("MAIN_APP_HEADER");
    return options;
  }, [formApp]);

  function rowActions(row: CategoryRow, withTags: boolean) {
    return (
      <div className="flex justify-end gap-1.5">
        {withTags ? (
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            onClick={() => setTagging(row)}
            aria-label={`Edit facet tags for ${row.name}`}
          >
            <Tags className="size-3.5" /> Tags
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={() => openEdit(row)}
          aria-label={`Edit ${row.name}`}
        >
          <Pencil className="size-3.5" /> Edit
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="text-destructive hover:text-destructive"
          onClick={() => askDelete(row)}
          aria-label={`Delete ${row.name}`}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    );
  }

  function toggleExpanded(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Categories"
        description="One taxonomy for Mart, Food, Pharma and the home rail. Deactivating a category hides its whole branch; deletes are restorable for 7 days."
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-2"
              onClick={() => setRailSettingsOpen(true)}
            >
              <LayoutGrid className="size-4" /> Rail layout settings
            </Button>
            <Button size="sm" className="gap-2" onClick={openCreate}>
              <Plus className="size-4" /> New category
            </Button>
          </div>
        }
      />

      {gstError ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[12px] text-muted-foreground">
          GST rates could not be loaded ({gstError}). Saving a category will be blocked until they
          load.
        </p>
      ) : null}

      <SectionCard bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-border px-3 py-2.5 xl:flex-row xl:items-center">
          <div className="flex flex-wrap items-center gap-1.5">
            {TABS.map((t) => (
              <FilterChip
                key={t}
                label={`${APP_LABEL[t]} (${appCounts[t]})`}
                active={!showTrash && tab === t}
                onClick={() => {
                  setTab(t);
                  setShowTrash(false);
                  setSelected(new Set());
                }}
              />
            ))}
            <span aria-hidden className="mx-1 h-4 w-px bg-border" />
            <FilterChip
              label={`Trash (${trashed.length})`}
              active={showTrash}
              onClick={() => {
                setShowTrash((v) => !v);
                setSelected(new Set());
              }}
            />
          </div>

          {!showTrash ? (
            <div className="flex flex-1 flex-wrap items-center gap-2 xl:justify-end">
              <div
                role="group"
                aria-label="Category view"
                className="inline-flex shrink-0 items-center rounded-md border border-border p-0.5"
              >
                {(
                  [
                    { value: "tree", label: "Categories → Sub-categories" },
                    { value: "flat", label: "All sub-categories" },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={view === option.value}
                    onClick={() => setView(option.value)}
                    className={cn(
                      "focus-ringed rounded px-2.5 py-1 text-[12px] transition-colors",
                      view === option.value
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="relative min-w-48 flex-1 xl:max-w-72">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  aria-label="Search categories"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name, Tamil name or slug"
                  className="h-8 pl-8 text-[12px]"
                />
              </div>

              <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
                <SelectTrigger aria-label="Filter by status" className="h-8 w-32 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All</SelectItem>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="INACTIVE">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground xl:ml-auto">
              Deleted categories are restorable for 7 days, then removed permanently.
            </p>
          )}
        </div>

        {showTrash ? (
          <>
            {selected.size > 0 ? (
              <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
                <span className="text-[12px] text-muted-foreground">
                  {selected.size} selected
                </span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => setSelected(new Set())}>
                    Clear
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-destructive hover:text-destructive"
                    onClick={() => setConfirmPurge(true)}
                  >
                    <Trash2 className="size-3.5" /> Delete forever
                  </Button>
                </div>
              </div>
            ) : null}
            <DataShell
              loading={trashLoading}
              error={trashError ?? undefined}
              isEmpty={trashed.length === 0}
              empty={
                <EmptyState
                  title="Nothing deleted"
                  description="Deleted categories appear here for 7 days so a mistake can be undone."
                />
              }
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        aria-label="Select all deleted categories"
                        checked={
                          trashed.length > 0 && trashed.every((r) => selected.has(r.id))
                            ? true
                            : trashed.some((r) => selected.has(r.id))
                              ? "indeterminate"
                              : false
                        }
                        onCheckedChange={(v) =>
                          setSelected(v ? new Set(trashed.map((r) => r.id)) : new Set())
                        }
                      />
                    </TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Parent</TableHead>
                    <TableHead>Deleted</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {trashed.map((row) => (
                    <TableRow key={row.id} className="h-12">
                      <TableCell>
                        <Checkbox
                          aria-label={`Select ${row.name}`}
                          checked={selected.has(row.id)}
                          onCheckedChange={(v) =>
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (v) next.add(row.id);
                              else next.delete(row.id);
                              return next;
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className="text-[13px] font-medium">
                        {row.name}
                        <span className="num block text-[11px] text-muted-foreground">{row.id}</span>
                      </TableCell>
                      <TableCell className="text-[12px] text-muted-foreground">
                        {parentName(row.parentId)}
                      </TableCell>
                      <TableCell className="num text-[12px] text-muted-foreground">
                        <StatusPill status="DELETED" />
                        <span className="block">
                          {row.deletedAt ? formatDateTime(row.deletedAt) : "—"}
                        </span>
                        {row.purgeAt ? (
                          <span className="block text-[11px]">
                            purge {formatDateTime(row.purgeAt)}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-w-56 truncate text-[12px] text-muted-foreground">
                        {row.deleteReason || "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() => void restoreRow(row)}
                        >
                          <RotateCcw className="size-3.5" /> Restore
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </DataShell>
          </>
        ) : view === "tree" ? (
          <DataShell
            loading={loading}
            error={error ?? undefined}
            isEmpty={treeRows.length === 0}
            empty={
              <EmptyState
                title={query || status !== "ALL" ? "No matches" : "No categories yet"}
                description={
                  query || status !== "ALL"
                    ? "Clear the search or status filter to see the whole tree."
                    : "Create a top-level category, then add its sub-categories."
                }
              />
            }
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Category</TableHead>
                  <TableHead>Sub-categories</TableHead>
                  <TableHead>GST</TableHead>
                  <TableHead className="text-right">Products</TableHead>
                  <TableHead>Active</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {treeRows.map(({ parent, kids }) => {
                  const childCount = childrenOf(parent.id).length;
                  const open = expanded.has(parent.id) || query.trim() !== "";
                  return (
                    <Fragment key={parent.id}>
                      <TableRow className="h-14">
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => toggleExpanded(parent.id)}
                              aria-expanded={open}
                              aria-label={`${open ? "Collapse" : "Expand"} ${parent.name}`}
                              className="focus-ringed rounded p-0.5 text-muted-foreground hover:text-foreground"
                            >
                              <ChevronRight
                                className={cn(
                                  "size-4 transition-transform duration-200 motion-reduce:transition-none",
                                  open && "rotate-90",
                                )}
                              />
                            </button>
                            {parent.iconUrl ? (
                              <img
                                src={parent.iconUrl}
                                alt=""
                                width={24}
                                height={24}
                                className="size-6 rounded object-cover"
                                loading="lazy"
                              />
                            ) : (
                              <span
                                aria-hidden
                                className="flex size-6 items-center justify-center rounded bg-muted text-[10px] font-medium text-muted-foreground"
                              >
                                {parent.name.slice(0, 1).toUpperCase()}
                              </span>
                            )}
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => toggleExpanded(parent.id)}
                                className="focus-ringed block max-w-60 truncate rounded text-left text-[13px] font-medium hover:underline"
                              >
                                {parent.name}
                              </button>
                              {parent.nameTa ? (
                                <span className="block max-w-60 truncate text-[12px] text-muted-foreground">
                                  {parent.nameTa}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                              {childCount} sub-categor{childCount === 1 ? "y" : "ies"}
                            </span>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 gap-1 px-1.5 text-[11px]"
                              onClick={() => openSubCreate(parent)}
                              aria-label={`Add a sub-category to ${parent.name}`}
                            >
                              <Plus className="size-3" /> Sub
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell>
                          <GstCell row={parent} />
                        </TableCell>
                        <TableCell className="num text-right text-[12px] text-muted-foreground">
                          {parent.productCount ?? 0}
                        </TableCell>
                        <TableCell>
                          <Switch
                            checked={parent.isActive}
                            onCheckedChange={() => void toggleActive(parent)}
                            aria-label={`${parent.isActive ? "Deactivate" : "Activate"} ${parent.name}`}
                          />
                        </TableCell>
                        <TableCell className="text-right">{rowActions(parent, false)}</TableCell>
                      </TableRow>

                      {open ? (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={6} className="p-0">
                            <div className="border-l-2 border-border bg-muted/20 pl-4">
                              {kids.length === 0 ? (
                                <p className="px-3 py-3 text-[12px] text-muted-foreground">
                                  {childCount > 0
                                    ? "No sub-categories match the current search or status."
                                    : "No sub-categories yet — add the first one with + Sub."}
                                </p>
                              ) : (
                                <table className="w-full">
                                  <thead>
                                    <tr className="border-b border-border text-[11px] text-muted-foreground">
                                      <th className="px-3 py-1.5 text-left font-medium">
                                        Sub-category
                                      </th>
                                      <th className="px-3 py-1.5 text-left font-medium">GST</th>
                                      <th className="px-3 py-1.5 text-left font-medium">
                                        Specs / Tags
                                      </th>
                                      <th className="px-3 py-1.5 text-right font-medium">
                                        Products
                                      </th>
                                      <th className="px-3 py-1.5 text-left font-medium">Active</th>
                                      <th className="px-3 py-1.5 text-right font-medium">
                                        Actions
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {kids.map((kid) => (
                                      <tr
                                        key={kid.id}
                                        className="border-b border-border/60 last:border-b-0"
                                      >
                                        <td className="px-3 py-2">
                                          <span className="block max-w-56 truncate text-[13px] font-medium">
                                            {kid.name}
                                          </span>
                                          {kid.nameTa ? (
                                            <span className="block max-w-56 truncate text-[11px] text-muted-foreground">
                                              {kid.nameTa}
                                            </span>
                                          ) : null}
                                        </td>
                                        <td className="px-3 py-2">
                                          <GstCell row={kid} />
                                        </td>
                                        <td className="px-3 py-2">
                                          <SpecsCell row={kid} />
                                        </td>
                                        <td className="num px-3 py-2 text-right text-[12px] text-muted-foreground">
                                          {kid.productCount ?? 0}
                                        </td>
                                        <td className="px-3 py-2">
                                          <Switch
                                            checked={kid.isActive}
                                            onCheckedChange={() => void toggleActive(kid)}
                                            aria-label={`${kid.isActive ? "Deactivate" : "Activate"} ${kid.name}`}
                                          />
                                        </td>
                                        <td className="px-3 py-2">
                                          {rowActions(kid, true)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </DataShell>
        ) : (
          <>
            <DataShell
              loading={loading}
              error={error ?? undefined}
              isEmpty={flatRows.length === 0}
              empty={
                <EmptyState
                  title="No sub-categories match"
                  description="Clear the search or status filter, or add a sub-category from its parent row."
                />
              }
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Sub-category</TableHead>
                    <TableHead>Parent category</TableHead>
                    <TableHead>GST</TableHead>
                    <TableHead>Specs / Tags</TableHead>
                    <TableHead className="text-right">Products</TableHead>
                    <TableHead>Active</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedRows.map((row) => (
                    <TableRow key={row.id} className="h-14">
                      <TableCell>
                        <span className="block max-w-56 truncate text-[13px] font-medium">
                          {row.name}
                        </span>
                        {row.nameTa ? (
                          <span className="block max-w-56 truncate text-[12px] text-muted-foreground">
                            {row.nameTa}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-w-48 truncate text-[12px] text-muted-foreground">
                        {parentName(row.parentId)}
                      </TableCell>
                      <TableCell>
                        <GstCell row={row} />
                      </TableCell>
                      <TableCell>
                        <SpecsCell row={row} />
                      </TableCell>
                      <TableCell className="num text-right text-[12px] text-muted-foreground">
                        {row.productCount ?? 0}
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={row.isActive}
                          onCheckedChange={() => void toggleActive(row)}
                          aria-label={`${row.isActive ? "Deactivate" : "Activate"} ${row.name}`}
                        />
                      </TableCell>
                      <TableCell className="text-right">{rowActions(row, true)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </DataShell>
            {flatRows.length > PAGE_SIZE ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
                <span className="num text-[11px] text-muted-foreground">
                  {(currentPage - 1) * PAGE_SIZE + 1}–
                  {Math.min(currentPage * PAGE_SIZE, flatRows.length)} of {flatRows.length}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={currentPage <= 1}
                    onClick={() => setFlatPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <span className="num text-[11px] text-muted-foreground">
                    Page {currentPage} of {pageCount}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={currentPage >= pageCount}
                    onClick={() => setFlatPage((p) => Math.min(pageCount, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </SectionCard>

      <Sheet open={railSettingsOpen} onOpenChange={setRailSettingsOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Rail layout settings</SheetTitle>
            <SheetDescription>
              App-wide appearance of the home category rail: row count, tile size and the maximum
              number of visible tiles.
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            <CategoryRailLayoutCard />
          </div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={sheetOpen}
        onOpenChange={(next) => {
          if (!next) closeSheet();
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl lg:max-w-3xl">
          <SheetHeader>
            <SheetTitle>
              {editing ? `Edit ${editing.name}` : isSubMode ? "New sub-category" : "New category"}
            </SheetTitle>
            <SheetDescription>
              {isSubMode
                ? "A sub-category sits under one top-level category and carries its own GST rate, Tamil name and pack vocabulary. It is the only level sellers can list products against."
                : "A top-level category for one app is a container: it holds identity and its sub-categories, never a GST rate, pack vocabulary or products. Add at least one sub-category."}
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-5 px-4 pb-6">
            {editing || formParentLocked ? (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="rounded-full border border-border px-2 py-0.5">
                  {isSubMode ? "Sub-category" : "Top-level category"}
                </span>
                {isSubMode && parentRow ? <span>under {parentRow.name}</span> : null}
              </div>
            ) : (
              <div
                role="group"
                aria-label="Category level"
                className="inline-flex w-full items-center rounded-md border border-border p-0.5 sm:w-auto"
              >
                {(
                  [
                    { value: "root", label: "Top-Level Category" },
                    { value: "sub", label: "Sub-Category" },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={formMode === option.value}
                    onClick={() => changeMode(option.value)}
                    className={cn(
                      "focus-ringed flex-1 rounded px-3 py-1.5 text-[12px] transition-colors sm:flex-none",
                      formMode === option.value
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}

            {/* 1 — App & parent */}
            <section aria-labelledby="cat-section-level" className="space-y-3">
              <h3
                id="cat-section-level"
                className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                {isSubMode ? "App & parent" : "App"}
              </h3>
              <div className={cn("grid gap-3", isSubMode && "sm:grid-cols-2")}>
                <div className="space-y-1.5">
                  <Label>App</Label>
                  <Select
                    value={formApp}
                    onValueChange={(v) => changeApp(v as CategoryApp)}
                    disabled={formParentLocked}
                  >
                    <SelectTrigger aria-label="App">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {appSelectOptions.map((s) => (
                        <SelectItem key={s} value={s}>
                          {APP_LABEL[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {isSubMode ? (
                  <div className="space-y-1.5">
                    <Label>Parent category</Label>
                    <Select
                      value={formParentId}
                      onValueChange={setFormParentId}
                      disabled={formParentLocked || parentOptions.length === 0}
                    >
                      <SelectTrigger aria-label="Parent category">
                        <SelectValue
                          placeholder={
                            parentOptions.length === 0
                              ? "No active category in this app"
                              : "Pick a top-level category"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {parentOptions.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </div>
            </section>

            {/* 2 — Identity */}
            <section aria-labelledby="cat-section-identity" className="space-y-3">
              <h3
                id="cat-section-identity"
                className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                Identity
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="category-name">Name (English)</Label>
                  <Input
                    id="category-name"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder={isSubMode ? "e.g. Android phones" : "e.g. Electronics"}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-name-ta">Name (Tamil)</Label>
                  <Input
                    id="category-name-ta"
                    lang="ta"
                    value={formNameTa}
                    onChange={(e) => setFormNameTa(e.target.value)}
                    placeholder="தமிழில் மட்டும்"
                  />
                  {tamilFieldError(formNameTa, 120) ? (
                    <p className="text-[11px] text-destructive">
                      {tamilFieldError(formNameTa, 120)}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-name-kn">Name (Kannada)</Label>
                  <Input
                    id="category-name-kn"
                    lang="kn"
                    value={formNameKn}
                    onChange={(e) => setFormNameKn(e.target.value)}
                    placeholder={LANGUAGE_PLACEHOLDER.kn}
                  />
                  {localizedFieldError("kn", formNameKn, 120) ? (
                    <p className="text-[11px] text-destructive">
                      {localizedFieldError("kn", formNameKn, 120)}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-name-hi">Name (Hindi)</Label>
                  <Input
                    id="category-name-hi"
                    lang="hi"
                    value={formNameHi}
                    onChange={(e) => setFormNameHi(e.target.value)}
                    placeholder={LANGUAGE_PLACEHOLDER.hi}
                  />
                  {localizedFieldError("hi", formNameHi, 120) ? (
                    <p className="text-[11px] text-destructive">
                      {localizedFieldError("hi", formNameHi, 120)}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="category-name-ml">Name (Malayalam)</Label>
                  <Input
                    id="category-name-ml"
                    lang="ml"
                    value={formNameMl}
                    onChange={(e) => setFormNameMl(e.target.value)}
                    placeholder={LANGUAGE_PLACEHOLDER.ml}
                  />
                  {localizedFieldError("ml", formNameMl, 120) ? (
                    <p className="text-[11px] text-destructive">
                      {localizedFieldError("ml", formNameMl, 120)}
                    </p>
                  ) : null}
                </div>
                {isSubMode ? null : (
                  <div className="space-y-1.5">
                    <Label htmlFor="category-icon">Icon URL</Label>
                    <Input
                      id="category-icon"
                      value={formIconUrl}
                      onChange={(e) => setFormIconUrl(e.target.value)}
                      placeholder="https://…"
                    />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="category-sort">Sort order</Label>
                  <Input
                    id="category-sort"
                    value={formSortOrder}
                    onChange={(e) => setFormSortOrder(e.target.value)}
                    inputMode="numeric"
                  />
                </div>
              </div>
              {isSubMode ? null : (
                <CategoryRailImageField
                  value={formRailImageUrl}
                  onChange={setFormRailImageUrl}
                  onBusyChange={setRailImageBusy}
                />
              )}
              {isSubMode ? (
                <div className="space-y-1.5">
                  <Label htmlFor="category-search">Vendor search query</Label>
                  <Input
                    id="category-search"
                    value={formSearchQuery}
                    onChange={(e) => setFormSearchQuery(e.target.value)}
                    placeholder="e.g. mobile phones"
                  />
                </div>
              ) : null}
            </section>

            {/* 3 — Tax & specs (sub-category only: a container never carries a leaf's slab or packs) */}
            {isSubMode ? (
              <section aria-labelledby="cat-section-tax" className="space-y-3">
                <h3
                  id="cat-section-tax"
                  className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  Tax &amp; specs
                </h3>
                <div className="space-y-1.5">
                  <Label>GST rate</Label>
                  {formApp === "FOOD" ? (
                    <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12px]">
                      <span className="num font-medium">{FOOD_GST_PCT}%</span> — every food category
                      is 5% (fixed).
                    </div>
                  ) : (
                    <>
                      <Select
                        value={formGstId}
                        onValueChange={setFormGstId}
                        disabled={gstLoading || gstRates.length === 0}
                      >
                        <SelectTrigger aria-label="GST rate">
                          <SelectValue
                            placeholder={gstLoading ? "Loading GST rates…" : "Pick a GST rate"}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {gstForApp(formApp).map((g) => (
                            <SelectItem key={g.id} value={g.id}>
                              {g.name} — {g.gstRatePct}%
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="num text-[11px] text-muted-foreground">
                        {formGstId && gstById.get(formGstId)
                          ? `GST ${gstById.get(formGstId)?.gstRatePct}%`
                          : "Mandatory — pick the slab that applies."}
                      </p>
                    </>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="category-units">Allowed units</Label>
                    <Input
                      id="category-units"
                      value={formUnits}
                      onChange={(e) => setFormUnits(e.target.value)}
                      placeholder="g, kg, ml, L, Pcs, Pack"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Comma-separated. The seller&apos;s product form offers only these units.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="category-sizes">Pack size specs</Label>
                    <Input
                      id="category-sizes"
                      value={formSizes}
                      onChange={(e) => setFormSizes(e.target.value)}
                      placeholder="500g, 1 kg, 6 Pcs"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Comma-separated quick-pick chips. Empty lets the seller type the size.
                    </p>
                  </div>
                </div>
              </section>
            ) : null}

            {/* 4 — Visibility */}
            <section aria-labelledby="cat-section-visibility" className="space-y-2">
              <h3
                id="cat-section-visibility"
                className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
              >
                Visibility
              </h3>
              <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <label htmlFor="category-active" className="text-[13px]">
                  Active
                  <span className="block text-[11px] text-muted-foreground">
                    Hidden with its whole branch when off, without deleting anything.
                  </span>
                </label>
                <Switch
                  id="category-active"
                  checked={formActive}
                  onCheckedChange={setFormActive}
                />
              </div>
              {isSubMode || formApp === "FOOD" ? null : (
                <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2.5">
                  <label htmlFor="category-home-rail" className="text-[13px]">
                    Show on Home Rail
                    <span className="block text-[11px] text-muted-foreground">
                      Adds this category to the shared main app header chips.
                    </span>
                  </label>
                  <Switch
                    id="category-home-rail"
                    checked={formApp === "MAIN_APP_HEADER" || formHomeRail}
                    disabled={formApp === "MAIN_APP_HEADER"}
                    onCheckedChange={setFormHomeRail}
                  />
                </div>
              )}
            </section>

            {/* 5 — Inline sub-categories (top-level container only) */}
            {isSubMode ? null : (
              <section aria-labelledby="cat-section-children" className="space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <h3
                    id="cat-section-children"
                    className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    Sub-categories
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Each appears inside this category&apos;s drill-in and is the only thing a
                    seller can file a listing under. Name, Tamil name and GST rate are mandatory.
                    {formApp === "MAIN_APP_HEADER"
                      ? " Main app header combines Mart + Pharma GST slabs."
                      : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={addSub}>
                  <Plus className="size-3.5" /> Add
                </Button>
              </div>
              {formSubs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-3 text-[12px] text-muted-foreground">
                  No sub-categories yet — a top-level category needs at least one leaf for sellers to
                  list against.
                </p>
              ) : (
                <div className="space-y-3">
                  {formSubs.map((sub) => {
                    const nameTaError = tamilFieldError(sub.nameTa, 120);
                    return (
                      <div key={sub.key} className="space-y-2 rounded-lg border border-border p-3">
                        <div className="flex items-end gap-2">
                          <div className="flex-1 space-y-1.5">
                            <Label htmlFor={`${sub.key}-name`}>Name</Label>
                            <Input
                              id={`${sub.key}-name`}
                              value={sub.name}
                              onChange={(e) => updateSub(sub.key, { name: e.target.value })}
                              placeholder="Sub-category name (e.g. Android)"
                            />
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-destructive hover:text-destructive"
                            onClick={() => removeSub(sub.key)}
                            aria-label={`Remove ${sub.name || "sub-category"}`}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                        <TranslatedFields
                          baseId={`${sub.key}-name`}
                          label="Name"
                          value={sub}
                          maxLength={120}
                          onChange={(language, text) =>
                            updateSub(sub.key, namePatch(language, text))
                          }
                        />
                        {nameTaError ? (
                          <p className="text-[11px] text-destructive">{nameTaError}</p>
                        ) : null}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor={formApp === "FOOD" ? undefined : `${sub.key}-gst`}>
                              GST rate
                            </Label>
                            {formApp === "FOOD" ? (
                              <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[12px]">
                                <span className="num font-medium">{FOOD_GST_PCT}%</span> (fixed)
                              </div>
                            ) : (
                              <Select
                                value={sub.gstRateCategoryId}
                                onValueChange={(v) =>
                                  updateSub(sub.key, { gstRateCategoryId: v })
                                }
                              >
                                <SelectTrigger id={`${sub.key}-gst`} aria-label="GST rate">
                                  <SelectValue placeholder="GST rate" />
                                </SelectTrigger>
                                <SelectContent>
                                  {gstForApp(formApp).map((g) => (
                                    <SelectItem key={g.id} value={g.id}>
                                      {g.name} — {g.gstRatePct}%
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${sub.key}-units`}>Allowed units</Label>
                            <Input
                              id={`${sub.key}-units`}
                              value={sub.units}
                              onChange={(e) => updateSub(sub.key, { units: e.target.value })}
                              placeholder="g, kg, ml, L, Pcs, Pack"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${sub.key}-sizes`}>Pack size specs</Label>
                            <Input
                              id={`${sub.key}-sizes`}
                              value={sub.sizes}
                              onChange={(e) => updateSub(sub.key, { sizes: e.target.value })}
                              placeholder="500g, 1 kg, 6 Pcs"
                            />
                          </div>
                        </div>
                        <div className="flex items-center justify-between rounded-md bg-muted/40 px-2.5 py-1.5">
                          <label
                            htmlFor={`${sub.key}-active`}
                            className="text-[12px] text-muted-foreground"
                          >
                            Active
                          </label>
                          <Switch
                            id={`${sub.key}-active`}
                            checked={sub.isActive}
                            onCheckedChange={(v) => updateSub(sub.key, { isActive: v })}
                            aria-label={`${sub.isActive ? "Deactivate" : "Activate"} ${sub.name || "sub-category"}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              </section>
            )}

            <div className="flex justify-end gap-2 border-t border-border pt-4">
              <Button variant="outline" onClick={closeSheet}>
                Cancel
              </Button>
              <Button disabled={busy || railImageBusy} onClick={() => void save()}>
                {busy
                  ? "Saving..."
                  : editing
                    ? "Save changes"
                    : isSubMode
                      ? "Create sub-category"
                      : "Create category"}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => {
          if (!next) {
            setDeleting(null);
            setDeleteTarget("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Move {deleting?.name} to Deleted?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting ? (
                <>
                  The category and everything under it
                  {deleteImpact(deleting).categories > 1
                    ? ` (${deleteImpact(deleting).categories} categories)`
                    : ""}{" "}
                  leave the apps immediately and sit in Deleted for 7 days, then are removed
                  permanently.
                  {deleteImpact(deleting).products > 0 || deleteImpact(deleting).dishes > 0
                    ? ` ${deleteImpact(deleting).products} listing${
                        deleteImpact(deleting).products === 1 ? "" : "s"
                      } and ${deleteImpact(deleting).dishes} dish${
                        deleteImpact(deleting).dishes === 1 ? "" : "es"
                      } must move to another ${
                        deleting.parentId === null ? "category" : "sub-category"
                      } first.`
                    : " No listings or dishes are attached, so nothing needs to move."}
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {deleting &&
          (deleteImpact(deleting).products > 0 || deleteImpact(deleting).dishes > 0) ? (
            <div className="space-y-2">
              <Label htmlFor="delete-move-target">
                Move {deleteImpact(deleting).products} listing
                {deleteImpact(deleting).products === 1 ? "" : "s"} and {deleteImpact(deleting).dishes}{" "}
                dish{deleteImpact(deleting).dishes === 1 ? "" : "es"} to
              </Label>
              <select
                id="delete-move-target"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={deleteTarget}
                onChange={(e) => setDeleteTarget(e.target.value)}
              >
                <option value="">
                  {moveTargets(deleting).length === 0
                    ? `No other ${deleting.parentId === null ? "category" : "sub-category"} is available`
                    : `Select a ${deleting.parentId === null ? "category" : "sub-category"}`}
                </option>
                {moveTargets(deleting).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Only {deleting.parentId === null ? "top-level categories" : "sub-categories of the same parent level"} in {deleting.app} can receive them, so listings never change level.
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="delete-reason">Reason (optional)</Label>
            <Input
              id="delete-reason"
              value={deleteReason}
              maxLength={500}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="Why is this being deleted?"
            />
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={
                busy ||
                (deleting !== null &&
                  (deleteImpact(deleting).products > 0 || deleteImpact(deleting).dishes > 0) &&
                  !deleteTarget)
              }
              onClick={() => void confirmDelete()}
            >
              Move to Deleted
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmPurge} onOpenChange={setConfirmPurge}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {selected.size} categor{selected.size === 1 ? "y" : "ies"} forever?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the selected categories and everything under them. A category
              still referenced by a listing, store or menu is kept and reported — it cannot be purged
              until those references are gone. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => void purgeSelected()}>
              Delete forever
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AttributeManagerSheet category={tagging} onClose={() => setTagging(null)} />
    </div>
  );
}

export default CategoriesPage;
