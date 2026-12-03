import type { LegalMetrology, NetUnit, PackType } from "@/data/types";

/** Packaging forms the catalog accepts. Mirrors `catalog.products.pack_type` (0137). */
export const PACK_TYPES: { value: PackType; label: string }[] = [
  { value: "PIECE", label: "Piece" },
  { value: "PACKET", label: "Packet" },
  { value: "BUNDLE", label: "Bundle" },
  { value: "BOX", label: "Box" },
  { value: "KG", label: "Kilogram" },
  { value: "G", label: "Gram" },
  { value: "L", label: "Litre" },
  { value: "ML", label: "Millilitre" },
  { value: "STRIP", label: "Strip" },
  { value: "DOZEN", label: "Dozen" },
  { value: "SET", label: "Set" },
];

/** Net units the catalog accepts. Mirrors `catalog.products.net_unit` (0137). */
export const NET_UNITS: { value: NetUnit; label: string }[] = [
  { value: "piece", label: "piece" },
  { value: "tablet", label: "tablet" },
  { value: "sheet", label: "sheet" },
  { value: "pack", label: "pack" },
  { value: "g", label: "g" },
  { value: "kg", label: "kg" },
  { value: "ml", label: "ml" },
  { value: "l", label: "l" },
];

/** Unit-of-measure pack types lock their net unit so a seller cannot pick `KG` + `ml`. */
export function lockedNetUnit(packType: PackType | ""): NetUnit | undefined {
  switch (packType) {
    case "KG":
      return "kg";
    case "G":
      return "g";
    case "L":
      return "l";
    case "ML":
      return "ml";
    case "PIECE":
      return "piece";
    default:
      return undefined;
  }
}

/**
 * Maps one `taxonomy.category_pack_specs.allowed_units` label (seeded from
 * mart_image_taxonomy_v3.xlsx, e.g. `g`, `Pcs`, `Pack`) onto the pack type + net unit pair the
 * catalog stores. Unknown labels return null so the form falls back to its generic unit list.
 */
export function packUnitForAllowed(label: string): { packType: PackType; netUnit: NetUnit } | null {
  switch (label.trim().toLowerCase()) {
    case "g":
    case "gram":
    case "grams":
      return { packType: "G", netUnit: "g" };
    case "kg":
      return { packType: "KG", netUnit: "kg" };
    case "ml":
      return { packType: "ML", netUnit: "ml" };
    case "l":
      return { packType: "L", netUnit: "l" };
    case "pc":
    case "pcs":
    case "piece":
    case "pieces":
      return { packType: "PIECE", netUnit: "piece" };
    case "pack":
    case "packet":
      return { packType: "PACKET", netUnit: "pack" };
    case "box":
      return { packType: "BOX", netUnit: "piece" };
    case "set":
      return { packType: "SET", netUnit: "piece" };
    case "bunch":
      return { packType: "BUNDLE", netUnit: "pack" };
    case "dozen":
      return { packType: "DOZEN", netUnit: "piece" };
    default:
      return null;
  }
}

/**
 * Parses one `pack_size_specs` chip ("500g", "1.25L", "1 Pack", "6 Pcs", "1 Bunch") into the pack
 * type, quantity and net unit the form fields hold. Null when the chip is not a size.
 */
export function parsePackSpec(spec: string): { packType: PackType; netQty: number; netUnit: NetUnit } | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$/.exec(spec);
  if (!match) return null;
  const netQty = Number(match[1]);
  if (!(netQty > 0)) return null;
  const unit = packUnitForAllowed(match[2]!);
  return unit ? { ...unit, netQty } : null;
}

/**
 * Compact unit label a shopper reads: `l` → `L`, `piece` → `pc`, everything else stays lowercase
 * (`500 ml`, `1 kg`). No lowercase `1 l`.
 */
export function formatNetUnitLabel(unit: NetUnit | ""): string {
  switch (unit) {
    case "l":
      return "L";
    case "piece":
      return "pc";
    case "":
      return "";
    default:
      return unit;
  }
}

/** Formats one row's pack size for the shopper label: `1 L`, `500 ml`, `6 pc`. */
export function formatPackSize(netQty: number | undefined, unit: NetUnit | ""): string {
  if (!unit || netQty === undefined || !(netQty > 0)) return "";
  return `${netQty} ${formatNetUnitLabel(unit)}`;
}

/** Inverse of `packUnitForAllowed`: the pack type a chosen net unit locks the row to. */
export function packTypeForNetUnit(unit: NetUnit | ""): PackType | "" {
  switch (unit) {
    case "g":
      return "G";
    case "kg":
      return "KG";
    case "ml":
      return "ML";
    case "l":
      return "L";
    case "piece":
      return "PIECE";
    case "pack":
      return "PACKET";
    case "tablet":
      return "STRIP";
    default:
      return "";
  }
}

/** Legacy display string the shopper sees. Mirrors the gateway's `deriveUnit`. */
export function deriveUnit(packType: PackType | "", netQty: number | undefined, netUnit: NetUnit | ""): string {
  if (!packType || netQty === undefined || netQty <= 0) return "";
  const q = String(netQty);
  switch (packType) {
    case "KG":
    case "G":
    case "L":
    case "ML":
      return `${q} ${netUnit}`;
    case "PIECE":
      return netQty === 1 ? "1 piece" : `${q} pieces`;
    case "PACKET":
      return `Pack of ${q}`;
    case "BOX":
      return `Box of ${q}`;
    case "BUNDLE":
      return `Bundle of ${q}`;
    case "DOZEN":
      return `Dozen (${q})`;
    case "SET":
      return `Set of ${q}`;
    case "STRIP":
      return `Strip of ${q} ${netQty === 1 ? "tablet" : "tablets"}`;
    default:
      return "";
  }
}
