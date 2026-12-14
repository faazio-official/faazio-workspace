"use client";
// Superadmin facet-tag manager. A facet group (Patty, Cheese Type, Bun, Dosa Style) is NOT a
// sub-category — it is metadata attached to one leaf sub-category, authored here and applied by
// sellers as optional chips on a dish. Everything is a full replace: the sheet loads the current
// groups, edits locally, and saves them back in one call (ids are preserved so dish tags survive).
//
// A real group can carry 90+ options across five tabs (Patty → Chicken, Mutton & Seafood, Vegetables,
// Paneer, Others). So options render inside their filter tab, every level reorders, and each row shows
// its live dish usage: removing a tag that dishes already apply is never a blind action.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  fetchSubcategoryAttributes,
  replaceSubcategoryAttributes,
  type CategoryRow,
  type MenuAttributeGroupInput,
} from "@/lib/api";
import {
  matchFacetGroups,
  readWorkbook,
  SheetImportError,
  slugify,
  type ImportedGroup,
} from "@/lib/import/facetSheet";
import { cn } from "@/lib/utils";
import {
  LANGUAGE_LABEL,
  LANGUAGE_PLACEHOLDER,
  LOCALIZED_LANGUAGES,
  localizedFieldError,
  type LocalizedLanguage,
} from "@/lib/translationFields";

interface OptionRow {
  key: string;
  id?: string | undefined;
  label: string;
  /** Translated per language (0141 / 0214); blank = the gateway spells it from `label`. */
  nameTa: string;
  nameKn: string;
  nameHi: string;
  nameMl: string;
  /** The filter tab this option sits in (empty = the General / Untagged tab). */
  parentFilterTab: string;
  iconUrl: string;
  /** Comma-separated auto-tag keywords, e.g. "peri peri, peri-peri". */
  keywords: string;
  /** Live dishes applying this option (0 = saved but unused, undefined = not saved yet). */
  usedDishCount?: number | undefined;
}

interface GroupRow {
  key: string;
  id?: string | undefined;
  slug: string;
  displayName: string;
  /** Translated per language (0141 / 0214); blank = the gateway spells it from `displayName`. */
  nameTa: string;
  nameKn: string;
  nameHi: string;
  nameMl: string;
  inputType: "single_select" | "multi_select";
  options: OptionRow[];
  /** Live dishes applying any option of this group (undefined = a new, unsaved group). */
  usedDishCount?: number | undefined;
}

/** One tab of a group: its options in display order. `tab === ""` is General / Untagged. */
interface TabBlock {
  tab: string;
  options: OptionRow[];
}

/** What a pending delete would untag: the row, its live usage and the text to confirm. */
interface PendingDelete {
  kind: "group" | "option";
  groupKey: string;
  optionKey?: string | undefined;
  label: string;
  used: number;
}

/** What the last import matched, so the operator sees it before saving. */
interface ImportSummary {
  file: string;
  groupsAdded: number;
  groupsMatched: number;
  optionsAdded: number;
  optionsMatched: number;
}

const UNTAGGED_LABEL = "General / Untagged";

let seq = 0;
function nextKey(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

function newOption(tab = ""): OptionRow {
  return {
    key: nextKey("opt"),
    label: "",
    nameTa: "",
    nameKn: "",
    nameHi: "",
    nameMl: "",
    parentFilterTab: tab,
    iconUrl: "",
    keywords: "",
  };
}

function newGroup(): GroupRow {
  return {
    key: nextKey("grp"),
    slug: "",
    displayName: "",
    nameTa: "",
    nameKn: "",
    nameHi: "",
    nameMl: "",
    inputType: "multi_select",
    options: [newOption()],
  };
}

/** Copy a list with two positions swapped; an out-of-range index leaves it unchanged. */
function swapAt<T>(list: T[], a: number, b: number): T[] {
  const next = [...list];
  const left = next[a];
  const right = next[b];
  if (left === undefined || right === undefined) return next;
  next[a] = right;
  next[b] = left;
  return next;
}

/** Group a group's options by their filter tab, in first-appearance order, untagged first. */
function tabsOf(group: GroupRow): TabBlock[] {
  const blocks: TabBlock[] = [];
  for (const option of group.options) {
    const tab = option.parentFilterTab;
    const block = blocks.find((b) => b.tab === tab);
    if (block) block.options.push(option);
    else blocks.push({ tab, options: [option] });
  }
  return blocks.sort((a, b) => Number(a.tab !== "") - Number(b.tab !== ""));
}

/** `Used by 12 dishes` for a saved row, null when the row has no saved count yet. */
function usedLabel(count: number | undefined): string | null {
  if (count === undefined) return null;
  return `Used by ${count} dish${count === 1 ? "" : "es"}`;
}

/**
 * The four translated inputs of one group or option, in one grid so the operator fills a language row
 * at a time. A blank field is spelled from the English label on save, and each one is checked in its
 * own script here so a Tamil spelling can never be typed into the Kannada field unnoticed.
 */
function TranslatedInputs({
  baseId,
  label,
  value,
  onChange,
}: {
  baseId: string;
  label: string;
  value: { nameTa: string; nameKn: string; nameHi: string; nameMl: string };
  onChange: (language: LocalizedLanguage, text: string) => void;
}) {
  const names = translatedBy(value);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {LOCALIZED_LANGUAGES.map((language) => {
        const id = `${baseId}-${language}`;
        const error = localizedFieldError(language, names[language], 100);
        return (
          <div key={language} className="space-y-1.5">
            <Label htmlFor={id}>
              {label} ({LANGUAGE_LABEL[language]})
            </Label>
            <Input
              id={id}
              lang={language}
              value={names[language]}
              onChange={(e) => onChange(language, e.target.value)}
              placeholder={LANGUAGE_PLACEHOLDER[language]}
            />
            {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

/** One row's four translated fields keyed by language (blank = "not translated yet"). */
function translatedBy(row: {
  nameTa: string;
  nameKn: string;
  nameHi: string;
  nameMl: string;
}): Record<LocalizedLanguage, string> {
  return { ta: row.nameTa, kn: row.nameKn, hi: row.nameHi, ml: row.nameMl };
}

/** The one row field a language writes, as a patch the row updaters accept. */
function translationPatch(
  language: LocalizedLanguage,
  text: string,
): { nameTa?: string; nameKn?: string; nameHi?: string; nameMl?: string } {
  switch (language) {
    case "ta":
      return { nameTa: text };
    case "kn":
      return { nameKn: text };
    case "hi":
      return { nameHi: text };
    default:
      return { nameMl: text };
  }
}

/** The writable `nameTa`/`nameKn`/`nameHi`/`nameMl` shape: only the languages that were typed. */
function translationFields(row: {
  nameTa: string;
  nameKn: string;
  nameHi: string;
  nameMl: string;
}): { nameTa?: string; nameKn?: string; nameHi?: string; nameMl?: string } {
  const names = translatedBy(row);
  const out: { nameTa?: string; nameKn?: string; nameHi?: string; nameMl?: string } = {};
  for (const language of LOCALIZED_LANGUAGES) {
    const value = names[language].trim();
    if (!value) continue;
    if (language === "ta") out.nameTa = value;
    else if (language === "kn") out.nameKn = value;
    else if (language === "hi") out.nameHi = value;
    else out.nameMl = value;
  }
  return out;
}

/** The first translated field written in the wrong script, or null when every one is acceptable. */
function firstTranslatedError(
  rows: { nameTa: string; nameKn: string; nameHi: string; nameMl: string }[],
): string | null {
  for (const row of rows) {
    const names = translatedBy(row);
    for (const language of LOCALIZED_LANGUAGES) {
      const error = localizedFieldError(language, names[language], 100);
      if (error) return error;
    }
  }
  return null;
}

/** The rows a search keeps: every language's label plus the keywords, so "ಚಿಕನ್" finds Chicken. */
function matchesQuery(option: OptionRow, needle: string): boolean {
  if (!needle) return true;
  return [
    option.label,
    option.nameTa,
    option.nameKn,
    option.nameHi,
    option.nameMl,
    option.keywords,
  ].some((value) => value.toLowerCase().includes(needle));
}

/** Re-key one group or option row from the replace-all read. */
function toGroupRow(g: {
  id: string;
  slug: string;
  displayName: string;
  nameTa?: string | undefined;
  nameKn?: string | undefined;
  nameHi?: string | undefined;
  nameMl?: string | undefined;
  inputType: "single_select" | "multi_select";
  usedDishCount?: number | undefined;
  options: {
    id: string;
    label: string;
    nameTa?: string | undefined;
    nameKn?: string | undefined;
    nameHi?: string | undefined;
    nameMl?: string | undefined;
    parentFilterTab?: string | undefined;
    iconUrl?: string | undefined;
    keywords?: string[] | undefined;
    usedDishCount?: number | undefined;
  }[];
}): GroupRow {
  return {
    key: nextKey("grp"),
    id: g.id,
    slug: g.slug,
    displayName: g.displayName,
    nameTa: g.nameTa ?? "",
    nameKn: g.nameKn ?? "",
    nameHi: g.nameHi ?? "",
    nameMl: g.nameMl ?? "",
    inputType: g.inputType,
    usedDishCount: g.usedDishCount ?? 0,
    options: g.options.map((o) => ({
      key: nextKey("opt"),
      id: o.id,
      label: o.label,
      nameTa: o.nameTa ?? "",
      nameKn: o.nameKn ?? "",
      nameHi: o.nameHi ?? "",
      nameMl: o.nameMl ?? "",
      parentFilterTab: o.parentFilterTab ?? "",
      iconUrl: o.iconUrl ?? "",
      keywords: (o.keywords ?? []).join(", "),
      usedDishCount: o.usedDishCount ?? 0,
    })),
  };
}

export function AttributeManagerSheet({
  category,
  onClose,
}: {
  category: CategoryRow | null;
  onClose: () => void;
}) {
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [queries, setQueries] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newTabFor, setNewTabFor] = useState<string | null>(null);
  const [newTabName, setNewTabName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!category) {
      setGroups([]);
      setImportSummary(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setImportSummary(null);
    setQueries({});
    setCollapsed(new Set());
    fetchSubcategoryAttributes(category.id)
      .then((rows) => {
        if (cancelled) return;
        setGroups(rows.map(toGroupRow));
      })
      .catch(() => {
        if (!cancelled) setGroups([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [category]);

  const totals = useMemo(() => {
    let options = 0;
    let usedOptions = 0;
    for (const g of groups) {
      options += g.options.length;
      usedOptions += g.options.filter((o) => (o.usedDishCount ?? 0) > 0).length;
    }
    return { groups: groups.length, options, usedOptions };
  }, [groups]);

  if (!category) return null;

  // Narrowed once, so the handlers below never need a non-null assertion.
  const target = { id: category.id, name: category.name };

  function updateGroup(key: string, patch: Partial<GroupRow>) {
    setGroups((prev) => prev.map((g) => (g.key === key ? { ...g, ...patch } : g)));
  }

  function updateOption(groupKey: string, optionKey: string, patch: Partial<OptionRow>) {
    setGroups((prev) =>
      prev.map((g) =>
        g.key === groupKey
          ? { ...g, options: g.options.map((o) => (o.key === optionKey ? { ...o, ...patch } : o)) }
          : g,
      ),
    );
  }

  /** Move one group up/down. The array order is the saved `displayOrder`. */
  function moveGroup(key: string, delta: number) {
    setGroups((prev) => {
      const at = prev.findIndex((g) => g.key === key);
      if (at < 0) return prev;
      return swapAt(prev, at, at + delta);
    });
  }

  /** Move one option up/down inside its own tab, so a reorder never jumps tabs. */
  function moveOption(groupKey: string, optionKey: string, delta: number) {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.key !== groupKey) return g;
        const self = g.options.find((o) => o.key === optionKey);
        if (!self) return g;
        const inTab = g.options
          .map((option, index) => ({ option, index }))
          .filter((entry) => entry.option.parentFilterTab === self.parentFilterTab);
        const at = inTab.findIndex((entry) => entry.option.key === optionKey);
        const here = inTab[at];
        const there = inTab[at + delta];
        if (!here || !there) return g;
        return { ...g, options: swapAt(g.options, here.index, there.index) };
      }),
    );
  }

  /** Move a whole tab block up/down within its group. */
  function moveTab(groupKey: string, tab: string, delta: number) {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.key !== groupKey) return g;
        const blocks = tabsOf(g);
        const at = blocks.findIndex((b) => b.tab === tab);
        if (at < 0) return g;
        const ordered = swapAt(blocks, at, at + delta);
        return { ...g, options: ordered.flatMap((block) => block.options) };
      }),
    );
  }

  /** Rename a tab across every option in it, so one edit never leaves two spellings behind. */
  function renameTab(groupKey: string, from: string, to: string) {
    setGroups((prev) =>
      prev.map((g) =>
        g.key === groupKey
          ? {
              ...g,
              options: g.options.map((option) =>
                option.parentFilterTab === from ? { ...option, parentFilterTab: to } : option,
              ),
            }
          : g,
      ),
    );
  }

  /** + Add filter tab: an option carries the tab, so a tab exists once it holds one. */
  function addTab(groupKey: string) {
    const tab = newTabName.trim();
    if (!tab) return;
    setGroups((prev) =>
      prev.map((g) =>
        g.key === groupKey && !g.options.some((option) => option.parentFilterTab === tab)
          ? { ...g, options: [...g.options, newOption(tab)] }
          : g,
      ),
    );
    setNewTabFor(null);
    setNewTabName("");
  }

  function addOption(groupKey: string, tab: string) {
    setGroups((prev) =>
      prev.map((g) => (g.key === groupKey ? { ...g, options: [...g.options, newOption(tab)] } : g)),
    );
  }

  function setCollapsedTab(groupKey: string, tab: string, value: boolean) {
    const key = `${groupKey}:${tab}`;
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function dropOption(groupKey: string, optionKey: string) {
    setGroups((prev) =>
      prev.map((g) =>
        g.key === groupKey ? { ...g, options: g.options.filter((o) => o.key !== optionKey) } : g,
      ),
    );
  }

  function dropGroup(key: string) {
    setGroups((prev) => prev.filter((g) => g.key !== key));
  }

  /** Delete is destructive only when dishes apply the row, so that is when it asks first. */
  function requestOptionDelete(groupKey: string, option: OptionRow) {
    const used = option.usedDishCount ?? 0;
    if (used > 0) {
      setPendingDelete({
        kind: "option",
        groupKey,
        optionKey: option.key,
        label: option.label || "this option",
        used,
      });
      return;
    }
    dropOption(groupKey, option.key);
  }

  function requestGroupDelete(group: GroupRow) {
    const used = group.usedDishCount ?? 0;
    if (used > 0) {
      setPendingDelete({
        kind: "group",
        groupKey: group.key,
        label: group.displayName || "this group",
        used,
      });
      return;
    }
    dropGroup(group.key);
  }

  function confirmDelete() {
    if (!pendingDelete) return;
    if (pendingDelete.kind === "group") dropGroup(pendingDelete.groupKey);
    else if (pendingDelete.optionKey) dropOption(pendingDelete.groupKey, pendingDelete.optionKey);
    const dishes = pendingDelete.used === 1 ? "dish" : "dishes";
    toast.success(
      `${pendingDelete.label} is removed on save — ${pendingDelete.used} ${dishes} lose the tag`,
    );
    setPendingDelete(null);
  }

  /** Merge imported groups in, keeping existing ids so dish tags survive the round trip. */
  function mergeImport(imported: ImportedGroup[], file: string) {
    const next: GroupRow[] = groups.map((g) => ({
      ...g,
      options: g.options.map((o) => ({ ...o })),
    }));
    let groupsAdded = 0;
    let groupsMatched = 0;
    let optionsAdded = 0;
    let optionsMatched = 0;
    for (const incoming of imported) {
      const slug = incoming.slug || slugify(incoming.displayName);
      const existing =
        next.find((g) => g.slug === slug) ??
        next.find(
          (g) => g.displayName.trim().toLowerCase() === incoming.displayName.trim().toLowerCase(),
        );
      if (!existing) {
        groupsAdded += 1;
        next.push({
          key: nextKey("grp"),
          slug,
          displayName: incoming.displayName,
          nameTa: "",
          nameKn: "",
          nameHi: "",
          nameMl: "",
          inputType: incoming.inputType,
          options: incoming.options.map((option) => ({
            key: nextKey("opt"),
            label: option.label,
            nameTa: option.nameTa ?? "",
            nameKn: option.nameKn ?? "",
            nameHi: option.nameHi ?? "",
            nameMl: option.nameMl ?? "",
            parentFilterTab: option.tab ?? "",
            iconUrl: "",
            keywords: option.keywords.join(", "),
          })),
        });
        continue;
      }
      groupsMatched += 1;
      if (!existing.slug) existing.slug = slug;
      for (const option of incoming.options) {
        const hit = existing.options.find(
          (o) => o.label.trim().toLowerCase() === option.label.trim().toLowerCase(),
        );
        if (hit) {
          optionsMatched += 1;
          // A matched option keeps its id, and the sheet's own copy wins for a hand-edited label.
          // A language the field already holds is never replaced by the sheet's spelling.
          if (option.tab) hit.parentFilterTab = option.tab;
          if (option.nameTa && !hit.nameTa) hit.nameTa = option.nameTa;
          if (option.nameKn && !hit.nameKn) hit.nameKn = option.nameKn;
          if (option.nameHi && !hit.nameHi) hit.nameHi = option.nameHi;
          if (option.nameMl && !hit.nameMl) hit.nameMl = option.nameMl;
          if (option.keywords.length > 0) hit.keywords = option.keywords.join(", ");
          continue;
        }
        optionsAdded += 1;
        existing.options.push({
          key: nextKey("opt"),
          label: option.label,
          nameTa: option.nameTa ?? "",
          nameKn: option.nameKn ?? "",
          nameHi: option.nameHi ?? "",
          nameMl: option.nameMl ?? "",
          parentFilterTab: option.tab ?? "",
          iconUrl: "",
          keywords: option.keywords.join(", "),
        });
      }
    }
    setGroups(next);
    setImportSummary({ file, groupsAdded, groupsMatched, optionsAdded, optionsMatched });
    const totalGroups = groupsAdded + groupsMatched;
    const totalOptions = optionsAdded + optionsMatched;
    if (totalGroups === 0 || totalOptions === 0) {
      toast.error("No facet rows matched this sub-category", {
        description: "Check the Subcategory_ID / Sub_Category column in the sheet.",
      });
      return;
    }
    toast.success(`${totalGroups} groups, ${totalOptions} options matched`, {
      description: `${groupsAdded} new groups and ${optionsAdded} new options are ready to save.`,
    });
  }

  async function importFile(file: File) {
    setImporting(true);
    try {
      const grids = await readWorkbook(file);
      mergeImport(matchFacetGroups(grids, target), file.name);
    } catch (err) {
      toast.error("Could not read that workbook", {
        description: err instanceof SheetImportError ? err.message : "Try exporting it as .csv.",
      });
    } finally {
      setImporting(false);
    }
  }

  async function save() {
    const payload: MenuAttributeGroupInput[] = [];
    for (const [index, g] of groups.entries()) {
      const displayName = g.displayName.trim();
      if (!displayName) {
        toast.error("Every attribute group needs a name.");
        return;
      }
      const translatedError = firstTranslatedError([g, ...g.options]);
      if (translatedError) {
        toast.error("Check the translated names", { description: translatedError });
        return;
      }
      const options = g.options
        .filter((o) => o.label.trim())
        .map((o, order) => ({
          ...(o.id ? { id: o.id } : {}),
          label: o.label.trim(),
          ...translationFields(o),
          ...(o.parentFilterTab.trim() ? { parentFilterTab: o.parentFilterTab.trim() } : {}),
          ...(o.iconUrl.trim() ? { iconUrl: o.iconUrl.trim() } : {}),
          keywords: o.keywords
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean),
          // Explicit order: the gateway orders options by tab, then this value, then label.
          displayOrder: order,
        }));
      payload.push({
        ...(g.id ? { id: g.id } : {}),
        slug: g.slug.trim() || slugify(displayName),
        displayName,
        // A language left blank is spelled by the gateway from `displayName`, so the row ships in
        // all five languages whether or not the operator typed a translation.
        ...translationFields(g),
        inputType: g.inputType,
        displayOrder: index,
        options,
      });
    }
    setSaving(true);
    try {
      const saved = await replaceSubcategoryAttributes(target.id, payload);
      setGroups(saved.map(toGroupRow));
      setImportSummary(null);
      toast.success("Filter tags saved");
    } catch (err) {
      toast.error("Could not save the filter tags", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open onOpenChange={(next) => !next && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl lg:max-w-3xl">
        <SheetHeader>
          <SheetTitle>Filter tags · {category.name}</SheetTitle>
          <SheetDescription>
            Category-specific facets sellers apply to a dish (e.g. Patty, Cheese Type, Bun). They are
            separate from the category tree so they never create duplicate sub-categories. Options are
            grouped by their filter tab; every tag stays optional, and a delete that live dishes still
            use asks before it goes. Each name is authored in Tamil, Kannada, Hindi and Malayalam —
            a language left blank is spelled from the English one on save.
          </SheetDescription>
          {totals.options > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {totals.groups} group{totals.groups === 1 ? "" : "s"} · {totals.options} option
              {totals.options === 1 ? "" : "s"}
              {totals.usedOptions > 0 ? ` · ${totals.usedOptions} used by live dishes` : ""}
            </p>
          ) : null}
        </SheetHeader>

        <div className="space-y-4 px-4 pb-8">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              disabled={importing}
              onClick={() => importRef.current?.click()}
            >
              <FileSpreadsheet className="size-3.5" />
              {importing ? "Reading…" : "Import .xlsx / CSV"}
            </Button>
            <input
              ref={importRef}
              type="file"
              accept=".xlsx,.csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void importFile(file);
              }}
            />
            <span className="text-[11px] text-muted-foreground">
              Rows are matched to this sub-category by Subcategory_ID or Sub_Category.
            </span>
          </div>

          {importSummary ? (
            <div className="rounded-lg border border-info/40 bg-info-soft px-3 py-2 text-[11px] text-info">
              <p className="font-semibold">Imported {importSummary.file}</p>
              <p>
                {importSummary.groupsAdded} new group
                {importSummary.groupsAdded === 1 ? "" : "s"} · {importSummary.groupsMatched} matched
                · {importSummary.optionsAdded} new option
                {importSummary.optionsAdded === 1 ? "" : "s"} · {importSummary.optionsMatched}{" "}
                matched. Nothing is written until you save.
              </p>
              <button
                type="button"
                onClick={() => setImportSummary(null)}
                className="mt-1 font-semibold underline"
              >
                Dismiss
              </button>
            </div>
          ) : null}

          {loading ? (
            <p className="text-[12px] text-muted-foreground">Loading filter tags…</p>
          ) : groups.length === 0 ? (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[12px] text-muted-foreground">
              No filter tags yet. Add a group below — for example “Patty”, then its options (Chicken,
              Paneer, Aloo) — or import the workbook.
            </p>
          ) : null}

          {groups.map((group, groupIndex) => {
            const needle = (queries[group.key] ?? "").trim().toLowerCase();
            const blocks = tabsOf(group);
            const visible = group.options.filter((o) => matchesQuery(o, needle)).length;
            const used = usedLabel(group.usedDishCount);
            const usedCount = group.usedDishCount ?? 0;
            return (
              <div key={group.key} className="space-y-3 rounded-lg border border-border p-3">
                <div className="flex items-start gap-2">
                  <div className="flex flex-col gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5"
                      disabled={groupIndex === 0}
                      aria-label={`Move ${group.displayName || "group"} up`}
                      onClick={() => moveGroup(group.key, -1)}
                    >
                      <ArrowUp className="size-3" />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5"
                      disabled={groupIndex === groups.length - 1}
                      aria-label={`Move ${group.displayName || "group"} down`}
                      onClick={() => moveGroup(group.key, 1)}
                    >
                      <ArrowDown className="size-3" />
                    </Button>
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <Label htmlFor={`${group.key}-name`}>Group name</Label>
                    <Input
                      id={`${group.key}-name`}
                      value={group.displayName}
                      onChange={(e) =>
                        updateGroup(group.key, {
                          displayName: e.target.value,
                          slug: group.slug || slugify(e.target.value),
                        })
                      }
                      placeholder="e.g. Patty"
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-6 text-destructive"
                    onClick={() => requestGroupDelete(group)}
                    aria-label={`Remove ${group.displayName || "group"}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                      usedCount > 0
                        ? "bg-warning-soft text-warning"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {used ?? "New group — not saved yet"}
                  </span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                    {group.options.length} option{group.options.length === 1 ? "" : "s"}
                  </span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                    {blocks.filter((b) => b.tab).length} tab
                    {blocks.filter((b) => b.tab).length === 1 ? "" : "s"}
                  </span>
                </div>

                <TranslatedInputs
                  baseId={`${group.key}-name`}
                  label="Group name"
                  value={group}
                  onChange={(language, text) =>
                    updateGroup(group.key, translationPatch(language, text))
                  }
                />

                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-40 flex-1 space-y-1.5">
                    <Label htmlFor={`${group.key}-slug`}>Slug</Label>
                    <Input
                      id={`${group.key}-slug`}
                      value={group.slug}
                      onChange={(e) => updateGroup(group.key, { slug: slugify(e.target.value) })}
                      placeholder="patty"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${group.key}-type`}>Selection</Label>
                    <select
                      id={`${group.key}-type`}
                      value={group.inputType}
                      onChange={(e) =>
                        updateGroup(group.key, {
                          inputType: e.target.value as GroupRow["inputType"],
                        })
                      }
                      className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                    >
                      <option value="multi_select">Pick many</option>
                      <option value="single_select">Pick one</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12px] font-medium">Options</p>
                  <div className="flex items-center gap-1.5">
                    {group.options.length > 8 ? (
                      <div className="flex items-center gap-1 rounded-md border border-border px-2">
                        <Search className="size-3 text-muted-foreground" />
                        <input
                          value={queries[group.key] ?? ""}
                          onChange={(e) =>
                            setQueries((prev) => ({ ...prev, [group.key]: e.target.value }))
                          }
                          placeholder="Find an option"
                          aria-label={`Search ${group.displayName || "group"} options`}
                          className="h-7 w-28 bg-transparent text-[11px] outline-none"
                        />
                      </div>
                    ) : null}
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => {
                        setNewTabFor(newTabFor === group.key ? null : group.key);
                        setNewTabName("");
                      }}
                    >
                      <Plus className="size-3.5" /> Filter tab
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => addOption(group.key, "")}
                    >
                      <Plus className="size-3.5" /> Option
                    </Button>
                  </div>
                </div>

                {newTabFor === group.key ? (
                  <div className="flex items-end gap-2 rounded-md border border-border p-2">
                    <div className="flex-1 space-y-1.5">
                      <Label htmlFor={`${group.key}-new-tab`}>New filter tab</Label>
                      <Input
                        id={`${group.key}-new-tab`}
                        value={newTabName}
                        onChange={(e) => setNewTabName(e.target.value)}
                        placeholder="e.g. Paneer"
                      />
                    </div>
                    <Button size="sm" onClick={() => addTab(group.key)} disabled={!newTabName.trim()}>
                      Add
                    </Button>
                  </div>
                ) : null}

                {needle && visible === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    No option matches “{queries[group.key]}”.
                  </p>
                ) : null}

                {blocks.map((block, tabIndex) => {
                  const tabKey = `${group.key}:${block.tab}`;
                  const isCollapsed = collapsed.has(tabKey);
                  const label = block.tab || UNTAGGED_LABEL;
                  const shown = block.options.filter((o) => matchesQuery(o, needle));
                  const usedInTab = block.options.filter((o) => (o.usedDishCount ?? 0) > 0).length;
                  return (
                    <div key={tabKey} className="rounded-md border border-border">
                      <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
                        <button
                          type="button"
                          onClick={() => setCollapsedTab(group.key, block.tab, !isCollapsed)}
                          aria-expanded={!isCollapsed}
                          aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${label}`}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate text-[12px] font-semibold">{label}</span>
                          <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-semibold text-muted-foreground">
                            {block.options.length}
                          </span>
                          {usedInTab > 0 ? (
                            <span className="shrink-0 rounded-full bg-warning-soft px-1.5 text-[10px] font-semibold text-warning">
                              {usedInTab} used
                            </span>
                          ) : null}
                        </button>
                        {block.tab ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-1.5"
                            aria-label={`Rename tab ${block.tab}`}
                            onClick={() => setRenaming(renaming === tabKey ? null : tabKey)}
                          >
                            <Pencil className="size-3" />
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-1.5"
                          disabled={tabIndex === 0}
                          aria-label={`Move tab ${label} up`}
                          onClick={() => moveTab(group.key, block.tab, -1)}
                        >
                          <ArrowUp className="size-3" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-1.5"
                          disabled={tabIndex === blocks.length - 1}
                          aria-label={`Move tab ${label} down`}
                          onClick={() => moveTab(group.key, block.tab, 1)}
                        >
                          <ArrowDown className="size-3" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-1.5"
                          aria-label={`Add an option in ${label}`}
                          onClick={() => addOption(group.key, block.tab)}
                        >
                          <Plus className="size-3" />
                        </Button>
                      </div>

                      {renaming === tabKey ? (
                        <div className="border-b border-border px-2 py-1.5">
                          <Input
                            autoFocus
                            value={block.tab}
                            aria-label={`Tab name for ${label}`}
                            onChange={(e) => renameTab(group.key, block.tab, e.target.value)}
                            placeholder="Tab name"
                          />
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            Renaming moves all {block.options.length} option
                            {block.options.length === 1 ? "" : "s"} of this tab.
                          </p>
                        </div>
                      ) : null}

                      {isCollapsed ? null : shown.length === 0 ? (
                        <p className="px-2 py-2 text-[11px] text-muted-foreground">
                          No options in this tab yet.
                        </p>
                      ) : (
                        shown.map((option) => {
                          const optionUsed = usedLabel(option.usedDishCount);
                          const optionUsedCount = option.usedDishCount ?? 0;
                          const positionInTab = block.options.findIndex(
                            (o) => o.key === option.key,
                          );
                          return (
                            <div key={option.key} className="space-y-2 border-t border-border p-2">
                              <div className="flex items-end gap-1.5">
                                <div className="flex flex-col gap-1">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-1"
                                    disabled={positionInTab === 0}
                                    aria-label={`Move ${option.label || "option"} up in ${label}`}
                                    onClick={() => moveOption(group.key, option.key, -1)}
                                  >
                                    <ArrowUp className="size-3" />
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-1"
                                    disabled={positionInTab === block.options.length - 1}
                                    aria-label={`Move ${option.label || "option"} down in ${label}`}
                                    onClick={() => moveOption(group.key, option.key, 1)}
                                  >
                                    <ArrowDown className="size-3" />
                                  </Button>
                                </div>
                                <div className="flex-1 space-y-1.5">
                                  <Label htmlFor={`${option.key}-label`}>Label</Label>
                                  <Input
                                    id={`${option.key}-label`}
                                    value={option.label}
                                    onChange={(e) =>
                                      updateOption(group.key, option.key, { label: e.target.value })
                                    }
                                    placeholder="Chicken"
                                  />
                                </div>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="text-destructive"
                                  onClick={() => requestOptionDelete(group.key, option)}
                                  aria-label={`Remove ${option.label || "option"}`}
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              </div>

                              <span
                                className={cn(
                                  "inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                  optionUsedCount > 0
                                    ? "bg-warning-soft text-warning"
                                    : "bg-muted text-muted-foreground",
                                )}
                              >
                                {optionUsed ?? "New option — not saved yet"}
                              </span>

                              <TranslatedInputs
                                baseId={`${option.key}-label`}
                                label="Label"
                                value={option}
                                onChange={(language, text) =>
                                  updateOption(
                                    group.key,
                                    option.key,
                                    translationPatch(language, text),
                                  )
                                }
                              />
                              <div className="grid gap-2 sm:grid-cols-2">
                                <div className="space-y-1.5">
                                  <Label htmlFor={`${option.key}-tab`}>Filter tab (optional)</Label>
                                  <Input
                                    id={`${option.key}-tab`}
                                    value={option.parentFilterTab}
                                    onChange={(e) =>
                                      updateOption(group.key, option.key, {
                                        parentFilterTab: e.target.value,
                                      })
                                    }
                                    placeholder="Chicken"
                                  />
                                </div>
                                <div className="space-y-1.5">
                                  <Label htmlFor={`${option.key}-icon`}>Icon URL (optional)</Label>
                                  <Input
                                    id={`${option.key}-icon`}
                                    value={option.iconUrl}
                                    onChange={(e) =>
                                      updateOption(group.key, option.key, {
                                        iconUrl: e.target.value,
                                      })
                                    }
                                    placeholder="https://…"
                                  />
                                </div>
                              </div>
                              <div className="space-y-1.5">
                                <Label htmlFor={`${option.key}-keywords`}>
                                  Auto-tag keywords (comma separated)
                                </Label>
                                <Input
                                  id={`${option.key}-keywords`}
                                  value={option.keywords}
                                  onChange={(e) =>
                                    updateOption(group.key, option.key, {
                                      keywords: e.target.value,
                                    })
                                  }
                                  placeholder="peri peri, peri-peri"
                                />
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="gap-1.5"
              onClick={() => setGroups((p) => [...p, newGroup()])}
            >
              <Plus className="size-3.5" /> Add group
            </Button>
            <span
              className={cn("text-[11px] text-muted-foreground", groups.length === 0 && "hidden")}
            >
              Tags are preserved across saves when their ids are unchanged.
            </span>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
              <Button disabled={saving || loading} onClick={() => void save()}>
                {saving ? "Saving…" : "Save filter tags"}
              </Button>
            </div>
          </div>
        </div>

        {pendingDelete ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm filter tag removal"
            className="fixed inset-0 z-[60] flex items-center justify-center bg-foreground/50 p-4"
          >
            <div className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-card p-4">
              <p className="text-sm font-bold">Remove {pendingDelete.label}?</p>
              <p className="text-[12px] leading-relaxed text-muted-foreground">
                {pendingDelete.used} live dish
                {pendingDelete.used === 1 ? "" : "es"} currently use this tag. Saving removes it from
                those dishes, and putting it back means re-tagging every dish by hand.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setPendingDelete(null)}>
                  Cancel
                </Button>
                <Button className="text-destructive" onClick={confirmDelete}>
                  Remove tag
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
