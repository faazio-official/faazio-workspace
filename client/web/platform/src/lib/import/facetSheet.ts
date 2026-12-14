// Facet master import (Super Admin → Categories → Tags).
//
// A superadmin-authored workbook (`FOOD_TAXONOMY_DB_EXPORT.xlsx` and its `.csv` exports) is the source
// of the facet groups + options a leaf sub-category carries. This module turns a chosen file into those
// groups and options without adding a spreadsheet dependency: a `.xlsx` is a zip of OOXML parts, so it
// is unzipped with the platform's own `DecompressionStream` and read with `DOMParser`.
//
// Nothing here writes: the caller merges the result into the sheet state and saves it through the one
// replace-all PUT, so a bad import is a preview the operator discards rather than a silent write.
//
// The four translated names (`name_ta` / `name_kn` / `name_hi` / `name_ml`) are optional columns: a
// workbook that carries only the English label imports too, and every language it leaves out is spelled
// from that label by the same rule tables the forms use — the gateway re-checks and re-fills on write.

import { hasLatinLetters, transliterateTa } from "@/lib/transliterateTa";
import { transliterateIndic } from "@/lib/transliterateIndic";

/** One workbook sheet as a grid of cell strings (its first non-empty row may be a header). */
export interface SheetGrid {
  /** Worksheet name, or the file name for a CSV. Shown in the import preview. */
  name: string;
  rows: string[][];
}

/** One option found in an imported sheet, already matched to its group. */
export interface ImportedOption {
  label: string;
  nameTa?: string | undefined;
  nameKn?: string | undefined;
  nameHi?: string | undefined;
  nameMl?: string | undefined;
  tab?: string | undefined;
  keywords: string[];
}

/** One facet group found in an imported sheet, with its options in sheet order. */
export interface ImportedGroup {
  displayName: string;
  slug: string;
  inputType: "single_select" | "multi_select";
  options: ImportedOption[];
}

/** A failed read the caller can show verbatim — never a silent empty result. */
export class SheetImportError extends Error {}

/* ---------------------------------------------------------------- workbook → grids */

const ZIP_EOCD = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;

interface ZipEntry {
  method: number;
  compressedSize: number;
  localOffset: number;
}

/** A deflate reader, typed locally because the DOM lib lags the runtime that has it. */
type Inflate = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
type InflateCtor = new (format: string) => Inflate;

/** Read one `.xlsx`/`.csv` file into its sheets. Throws `SheetImportError` with a plain reason. */
export async function readWorkbook(file: File): Promise<SheetGrid[]> {
  if (/\.csv$/i.test(file.name) || file.type === "text/csv") {
    return [{ name: file.name, rows: parseDelimited(await file.text()) }];
  }
  if (!/\.xlsx$/i.test(file.name)) {
    throw new SheetImportError(`${file.name} is not a .xlsx or .csv file`);
  }
  const buffer = await file.arrayBuffer();
  const entries = readZip(buffer);
  const sharedEntry = entries.get("xl/sharedStrings.xml");
  const shared = sharedEntry ? sharedStrings(await entryText(buffer, sharedEntry)) : [];
  const names = await worksheetNames(buffer, entries);
  const sheets: SheetGrid[] = [];
  for (const [part, entry] of entries) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(part)) continue;
    const rows = sheetRows(await entryText(buffer, entry), shared);
    if (rows.length > 0) sheets.push({ name: names[part] ?? part, rows });
  }
  if (sheets.length === 0) {
    throw new SheetImportError(`${file.name} has no worksheet to read`);
  }
  return sheets;
}

/** Read the zip's central directory (an `.xlsx` is a plain deflate zip; no encryption, no zip64). */
function readZip(buffer: ArrayBuffer): Map<string, ZipEntry> {
  const view = new DataView(buffer);
  const decoder = new TextDecoder();
  let eocd = -1;
  // The end-of-central-directory record sits after the entries, within the last 64 KiB (its comment).
  const floor = Math.max(0, buffer.byteLength - 65558);
  for (let i = buffer.byteLength - 22; i >= floor; i -= 1) {
    if (view.getUint32(i, true) === ZIP_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SheetImportError("that file is not a readable .xlsx (no zip directory)");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buffer.byteLength || view.getUint32(offset, true) !== ZIP_CENTRAL) break;
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength));
    entries.set(name, {
      method: view.getUint16(offset + 10, true),
      compressedSize: view.getUint32(offset + 20, true),
      localOffset: view.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Decode one zip entry. A stored entry is sliced; a deflated one goes through the browser. */
async function entryBytes(buffer: ArrayBuffer, entry: ZipEntry): Promise<Uint8Array> {
  const header = new DataView(buffer, entry.localOffset, 30);
  const nameLength = header.getUint16(26, true);
  const extraLength = header.getUint16(28, true);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const data = new Uint8Array(buffer, start, entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method !== 8) {
    throw new SheetImportError("that workbook uses an unsupported compression");
  }
  const ctor = (globalThis as { DecompressionStream?: unknown }).DecompressionStream as
    | InflateCtor
    | undefined;
  if (!ctor) {
    throw new SheetImportError("this browser cannot unzip a workbook — import the .csv instead");
  }
  const stream = new Blob([data]).stream();
  const inflated = stream.pipeThrough(
    new ctor("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  return new Uint8Array(await new Response(inflated).arrayBuffer());
}

async function entryText(buffer: ArrayBuffer, entry: ZipEntry): Promise<string> {
  return new TextDecoder().decode(await entryBytes(buffer, entry));
}

/** The workbook's own sheet names, keyed by worksheet part (`xl/worksheets/sheet2.xml`). */
async function worksheetNames(
  buffer: ArrayBuffer,
  entries: Map<string, ZipEntry>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const relsEntry = entries.get("xl/_rels/workbook.xml.rels");
  const bookEntry = entries.get("xl/workbook.xml");
  if (!relsEntry || !bookEntry) return out;
  // `r:id` in workbook.xml → target part in the rels; a missing pair just falls back to the part.
  const targets = new Map<string, string>();
  for (const rel of parseXmlText(await entryText(buffer, relsEntry)).querySelectorAll("Relationship")) {
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (id && target) targets.set(id, target.replace(/^\.?\//, "").replace(/^xl\//, ""));
  }
  for (const sheet of parseXmlText(await entryText(buffer, bookEntry)).querySelectorAll("sheet")) {
    const name = sheet.getAttribute("name");
    const id = sheet.getAttribute("r:id") ?? sheet.getAttribute("id");
    const target = id ? targets.get(id) : undefined;
    if (name && target) out[`xl/${target}`] = name;
  }
  return out;
}

/** `<si>` → the concatenated text of its runs (a translated cell keeps every run). */
function sharedStrings(xml: string): string[] {
  const doc = parseXmlText(xml);
  return [...doc.querySelectorAll("si")].map((si) =>
    [...si.querySelectorAll("t")].map((t) => t.textContent ?? "").join(""),
  );
}

/** One worksheet part → a grid of strings, with sparse cells placed by their column reference. */
function sheetRows(xml: string, shared: string[]): string[][] {
  const doc = parseXmlText(xml);
  const rows: string[][] = [];
  for (const row of doc.querySelectorAll("row")) {
    const cells: string[] = [];
    let next = 0;
    for (const cell of row.querySelectorAll("c")) {
      const column = columnIndex(cell.getAttribute("r") ?? "");
      const index = column >= 0 ? column : next;
      const type = cell.getAttribute("t");
      const value =
        type === "inlineStr"
          ? [...cell.querySelectorAll("t")].map((t) => t.textContent ?? "").join("")
          : (cell.querySelector("v")?.textContent ?? "");
      cells[index] = type === "s" ? (shared[Number(value)] ?? "") : value;
      next = index + 1;
    }
    rows.push(Array.from({ length: cells.length }, (_, i) => cells[i] ?? ""));
  }
  return rows.filter((cells) => cells.some((c) => c.trim() !== ""));
}

/** `A1` / `AB12` → 0-based column index; -1 when the reference is missing. */
function columnIndex(ref: string): number {
  const letters = /^([A-Z]+)/.exec(ref.toUpperCase())?.[1];
  if (!letters) return -1;
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function parseXmlText(xml: string): Document {
  if (typeof DOMParser === "undefined") {
    throw new SheetImportError("this browser cannot read a workbook");
  }
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new SheetImportError("that workbook is not valid XML");
  return doc;
}

/* ---------------------------------------------------------------- CSV */

/** A small RFC-4180 reader: quoted fields, embedded commas and newlines, CRLF or LF. */
export function parseDelimited(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((c) => c.trim() !== ""));
}

/* ---------------------------------------------------------------- rows → facet groups */

/**
 * Column aliases accepted from the workbook, matched case- and space-insensitively. The four
 * translated columns (`name_ta`, `name_kn`, `name_hi`, `name_ml`) are optional: a sheet that names
 * only the English label imports too, and every language it leaves out is spelled from that label.
 */
const COLUMNS = {
  subcategory: ["subcategory id", "sub_category", "sub category", "subcategory", "sub-category"],
  group: ["facet group", "attribute group", "group name", "group_name", "group", "facet_group"],
  groupType: ["group type", "input type", "input_type", "selection"],
  tab: ["parent_filter_tab", "filter tab", "parent filter tab", "tab", "master tab group"],
  label: ["facet option", "option label", "option", "option_label", "label"],
  nameTa: ["name_ta", "label_ta", "tamil", "tamil name", "option_ta"],
  nameKn: ["name_kn", "label_kn", "kannada", "kannada name", "option_kn"],
  nameHi: ["name_hi", "label_hi", "hindi", "hindi name", "option_hi"],
  nameMl: ["name_ml", "label_ml", "malayalam", "malayalam name", "option_ml"],
  keywords: ["keywords", "keyword", "auto tag", "auto-tag", "auto tags"],
} as const;

type ColumnName = keyof typeof COLUMNS;
type ColumnMap = Partial<Record<ColumnName, number>>;

const normalize = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, " ");

function headerMap(cells: string[]): ColumnMap | null {
  const map: ColumnMap = {};
  cells.forEach((cell, index) => {
    const key = normalize(cell);
    if (!key) return;
    for (const name of Object.keys(COLUMNS) as ColumnName[]) {
      if (map[name] !== undefined) continue;
      if (COLUMNS[name].some((alias) => normalize(alias) === key)) {
        map[name] = index;
        return;
      }
    }
  });
  // A header needs a group and an option column; anything else is prose, not a facet sheet.
  return map.group !== undefined && map.label !== undefined ? map : null;
}

/**
 * One option's translated name: the workbook's own column when it has one, else the English label
 * spelled into that script. An English label without a Latin letter (a label already in the script, a
 * symbol) is left out rather than spelled, so a re-import never rewrites what is already right.
 */
function translatedName(
  label: string,
  value: string,
  spell: (text: string) => string,
): string | undefined {
  if (value) return value;
  return hasLatinLetters(label) ? spell(label) : undefined;
}

/**
 * Match every row that belongs to one sub-category onto facet groups. A row matches by sub-category id,
 * or by its name when the sheet carries a name instead of an id; a sheet with no sub-category column
 * applies to every row, so a single-group export imports too. A file with no recognisable header yields
 * no groups rather than invented ones.
 */
export function matchFacetGroups(
  grids: SheetGrid[],
  target: { id: string; name: string },
): ImportedGroup[] {
  const wanted = normalize(target.name);
  const wantedId = normalize(target.id);
  const byGroup = new Map<string, ImportedGroup>();
  for (const grid of grids) {
    let map: ColumnMap | null = null;
    for (const cells of grid.rows) {
      if (!map) {
        map = headerMap(cells);
        continue;
      }
      const columns: ColumnMap = map;
      const at = (name: ColumnName): string => {
        const index = columns[name];
        return index === undefined ? "" : (cells[index] ?? "").trim();
      };
      const owner = columns.subcategory === undefined ? "" : normalize(at("subcategory"));
      if (owner && owner !== wantedId && owner !== wanted && !owner.includes(wanted)) continue;
      const group = at("group");
      const label = at("label");
      if (!group || !label) continue;
      const key = normalize(group);
      let entry = byGroup.get(key);
      if (!entry) {
        entry = {
          displayName: group,
          slug: slugify(group),
          inputType: /single|one/i.test(at("groupType")) ? "single_select" : "multi_select",
          options: [],
        };
        byGroup.set(key, entry);
      }
      if (entry.options.some((option) => normalize(option.label) === normalize(label))) continue;
      entry.options.push({
        label,
        nameTa: translatedName(label, at("nameTa"), transliterateTa),
        nameKn: translatedName(label, at("nameKn"), (text) => transliterateIndic("kn", text)),
        nameHi: translatedName(label, at("nameHi"), (text) => transliterateIndic("hi", text)),
        nameMl: translatedName(label, at("nameMl"), (text) => transliterateIndic("ml", text)),
        tab: at("tab") || undefined,
        keywords: at("keywords")
          .split(/[,;|]/)
          .map((keyword) => keyword.trim().toLowerCase())
          .filter(Boolean),
      });
    }
  }
  return [...byGroup.values()];
}

/** The id form of a group name (the same rule the portal's slug fields use). */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
}
