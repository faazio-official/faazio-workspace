#!/usr/bin/env node
/**
 * gen-pharma-taxonomy-migration.mjs — turn the final PHARMA taxonomy workbook into one SQL migration.
 *
 * Input:  pharma_atomic_taxonomy_v2.xlsx (repo root, one sheet: App / Record_Type / Category /
 *         Sub_Category / GST_Category_Name / GST_Slug / GST_Rate / GST_Rule_Status)
 * Output: server/supabase/migrations/0168_pharma_taxonomy_v2.sql
 *
 * The workbook is the source of truth for the PHARMA category tree: every CSV row is one leaf under
 * its Category root, and carries the GST category + rate the checkout must apply. The emitted
 * migration mirrors 0166 (the mart v3 replacement): upsert the tree, write GST per leaf, rebuild the
 * PHARMA header list, retire every legacy PHARMA node, then re-map every PHARMA listing and store.
 *
 * Listing re-map is expressed as ordered SQL rules rather than a frozen id list, so listings a
 * seller creates before the migration runs are mapped too:
 *   1. name rules   — specific drug/form keywords → leaf (earliest rule wins)
 *   2. label rules  — the legacy `category` label  → leaf
 *   3. unmatched    — link cleared, label kept (reported by diagnostics/pharma-v2-out-of-scope.sql)
 *
 * USAGE
 *   node scripts/gen-pharma-taxonomy-migration.mjs [--in pharma_atomic_taxonomy_v2.xlsx]
 */

import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const inIdx = process.argv.indexOf("--in");
const xlsxPath = path.join(
  root,
  inIdx > -1 ? process.argv[inIdx + 1] : "pharma_atomic_taxonomy_v2.xlsx",
);
const outPath = path.join(root, "server", "supabase", "migrations", "0168_pharma_taxonomy_v2.sql");
const MIG = "migration:0168";

// ---------------------------------------------------------------- read the workbook
// No spreadsheet dependency is installed in this repo, so unzip the OOXML parts directly.
const part = (name) => {
  try {
    return execFileSync("unzip", ["-p", xlsxPath, name], { maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
};
if (!part("xl/worksheets/sheet1.xml")) throw new Error(`${xlsxPath}: no worksheet found`);

const decode = (buf) =>
  String(buf)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

const sharedStrings = [];
const sstXml = part("xl/sharedStrings.xml") ? decode(part("xl/sharedStrings.xml")) : "";
for (const si of sstXml.match(/<si>[\s\S]*?<\/si>/g) ?? []) {
  sharedStrings.push((si.match(/<t[^>]*>[\s\S]*?<\/t>/g) ?? [])
    .map((t) => decode(t.replace(/<[^>]+>/g, "")))
    .join(""));
}

const colIndex = (ref) => {
  const letters = ref.replace(/\d+/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const sheetXml = decode(part("xl/worksheets/sheet1.xml"));
const rows = [];
for (const rowXml of sheetXml.match(/<row[^>]*>[\s\S]*?<\/row>/g) ?? []) {
  const cells = [];
  for (const cellXml of rowXml.match(/<c[^>]*\/>|<c[^>]*>[\s\S]*?<\/c>/g) ?? []) {
    const idx = colIndex((cellXml.match(/r="([A-Z]+\d+)"/) ?? [, "A1"])[1]);
    const isShared = /t="s"/.test(cellXml);
    const raw = (cellXml.match(/<v>([\s\S]*?)<\/v>/) ?? [, ""])[1];
    const inline = cellXml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
    cells[idx] = inline ? decode(inline[1]) : isShared ? sharedStrings[Number(raw)] ?? "" : decode(raw);
  }
  rows.push(Array.from(cells, (v) => (v ?? "").trim()));
}
if (!rows.length) throw new Error(`${xlsxPath}: empty worksheet`);

const header = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, "_"));
const need = ["category", "sub_category", "gst_category_name", "gst_slug", "gst_rate"];
for (const col of need) {
  if (!header.includes(col)) throw new Error(`${xlsxPath}: missing column "${col}" (saw ${header.join(", ")})`);
}
const at = (row, col) => row[header.indexOf(col)] ?? "";

const data = rows
  .slice(1)
  .filter((r) => at(r, "category") && at(r, "sub_category"))
  .map((r) => ({
    category: at(r, "category"),
    sub: at(r, "sub_category"),
    gstName: at(r, "gst_category_name"),
    gstSlug: at(r, "gst_slug"),
    gstRate: Number(at(r, "gst_rate").replace(/[^\d.]/g, "")),
  }));
if (!data.length) throw new Error(`${xlsxPath}: no taxonomy rows`);

// ---------------------------------------------------------------- shapes
const slug = (s) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const ident = (s) => s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const sql = (s) => `'${String(s).replace(/'/g, "''")}'`;
const arr = (list) => `array[${list.map(sql).join(", ")}]::text[]`;

const ROOT_PREFIX = "cat_ph2_";
const LEAF_PREFIX = "sub_ph2_";
const rootId = (name) => ROOT_PREFIX + ident(name);
const leafId = (cat, sub) => LEAF_PREFIX + ident(cat) + "_" + ident(sub);

/** Catalogue-shape rows are store formats + fulfilment rules, not products: never on the home rail. */
const NON_PRODUCT_ROOTS = new Set(["Pharmacy Format", "Pharma Compliance"]);

const roots = [];
const leaves = [];
const seenRoot = new Set();
for (const r of data) {
  if (!seenRoot.has(r.category)) {
    seenRoot.add(r.category);
    roots.push({ name: r.category, id: rootId(r.category) });
  }
  leaves.push({ ...r, id: leafId(r.category, r.sub), parentId: rootId(r.category) });
}
const dupes = leaves.map((l) => l.id).filter((id, i, all) => all.indexOf(id) !== i);
if (dupes.length) throw new Error(`duplicate leaf ids: ${[...new Set(dupes)].join(", ")}`);

const gstByName = new Map(data.map((r) => [r.gstName, r]));
for (const r of data) {
  const ref = gstByName.get(r.gstName);
  if (r.gstSlug !== ref.gstSlug || r.gstRate !== ref.gstRate) {
    throw new Error(`GST mismatch for "${r.gstName}": slug/rate disagree across rows`);
  }
}

// ---------------------------------------------------------------- re-map rules
const L = {
  lifesavingOnco: leafId("Life-Saving Drugs", "Notified Oncology Immunotherapy Drugs"),
  lifesavingRare: leafId("Life-Saving Drugs", "Notified Rare Disease Drugs"),
  lifesavingCritical: leafId("Life-Saving Drugs", "Notified Critical Care Blood Factors"),
  fever: leafId("General Medicine", "Fever Analgesics"),
  nsaid: leafId("General Medicine", "Pain Relief NSAIDs"),
  cold: leafId("General Medicine", "Cold Decongestants"),
  cough: leafId("General Medicine", "Cough Syrups"),
  antibiotic: leafId("General Medicine", "Antibiotics"),
  antiviral: leafId("General Medicine", "Antivirals"),
  antifungal: leafId("General Medicine", "Antifungals"),
  antacid: leafId("General Medicine", "Acidity Antacids"),
  laxative: leafId("General Medicine", "Laxatives"),
  antidiarrheal: leafId("General Medicine", "Anti-Diarrheal Formulations"),
  antihistamine: leafId("General Medicine", "Anti-Allergic Antihistamines"),
  ors: leafId("General Medicine", "Oral Rehydration Salts"),
  rxMultivit: leafId("General Medicine", "Prescription Multivitamins"),
  oralAntidiabetic: leafId("Chronic Care", "Oral Anti-Diabetics"),
  insulinPen: leafId("Chronic Care", "Insulin Pens"),
  insulinVial: leafId("Chronic Care", "Insulin Vials"),
  statin: leafId("Chronic Care", "Cardiac Statins"),
  antihypertensive: leafId("Chronic Care", "Hypertension Antihypertensives"),
  thinner: leafId("Chronic Care", "Blood Thinners"),
  inhaler: leafId("Chronic Care", "Asthma Inhalers"),
  respule: leafId("Chronic Care", "Nebulizer Respules"),
  thyroid: leafId("Chronic Care", "Thyroid Medications"),
  epilepsy: leafId("Chronic Care", "Neurology Epilepsy Medications"),
  psychiatry: leafId("Chronic Care", "Psychiatry Medications"),
  urology: leafId("Chronic Care", "Urology Kidney Care"),
  hepatology: leafId("Chronic Care", "Hepatology Liver Care"),
  arthritis: leafId("Chronic Care", "Arthritis Bone Health"),
  oncoNonExempt: leafId("Chronic Care", "Non-Exempt Oncology Drugs"),
  earWax: leafId("ENT Medicals", "Ear Wax Drops"),
  earAntibiotic: leafId("ENT Medicals", "Antibiotic Ear Drops"),
  nasalSpray: leafId("ENT Medicals", "Medicated Nasal Spray"),
  salineNasal: leafId("ENT Medicals", "Saline Nasal Drops"),
  lozenge: leafId("ENT Medicals", "Medicated Throat Lozenges"),
  gargle: leafId("ENT Medicals", "Medicated Gargle Solution"),
  eyeLubricating: leafId("Eye Medicals", "Lubricating Eye Drops"),
  eyeAntibiotic: leafId("Eye Medicals", "Antibiotic Eye Drops"),
  eyeGlaucoma: leafId("Eye Medicals", "Anti-Glaucoma Eye Drops"),
  mouthUlcer: leafId("Dental Medicals", "Mouth Ulcer Gel"),
  desensitizing: leafId("Dental Medicals", "Medicated Desensitizing Toothpaste"),
  gumPaint: leafId("Dental Medicals", "Medicated Gum Paint"),
  fungalCream: leafId("Dermatology", "Anti-Fungal Skin Cream"),
  antibacterialOint: leafId("Dermatology", "Anti-Bacterial Ointment"),
  acneGel: leafId("Dermatology", "Prescription Acne Gel"),
  eczema: leafId("Dermatology", "Eczema Psoriasis Cream"),
  minoxidil: leafId("Dermatology", "Minoxidil Hair Regrowth Solution"),
  antidandruff: leafId("Dermatology", "Anti-Dandruff Ketoconazole Shampoo"),
  syndetSoap: leafId("Dermatology", "Medicated Syndet Soap"),
  sunscreen: leafId("Dermatology", "Dermatological Sunscreen"),
  retinol: leafId("Dermatology", "Anti-Aging Retinol Serum"),
  pigmentation: leafId("Dermatology", "Pigmentation Correction Cream"),
  pediatricFever: leafId("Pediatric Care", "Pediatric Fever Drops"),
  pediatricCough: leafId("Pediatric Care", "Pediatric Cough Syrup"),
  pediatricAntibiotic: leafId("Pediatric Care", "Pediatric Antibiotic Suspension"),
  gynecology: leafId("Women Health", "Gynecology Formulations"),
  prenatal: leafId("Women Health", "Prenatal Folic Acid"),
  contraceptive: leafId("Women Health", "Oral Contraceptive Pills"),
  pregnancyKit: leafId("Women Health", "Pregnancy Test Kit"),
  ovulationKit: leafId("Women Health", "Ovulation Test Kit"),
  dogMedicine: leafId("Veterinary Medicals", "Dog Allopathic Medicine"),
  catMedicine: leafId("Veterinary Medicals", "Cat Allopathic Medicine"),
  dewormer: leafId("Veterinary Medicals", "Pet Dewormer Tablets"),
  tickFlea: leafId("Veterinary Medicals", "Pet Tick Flea Treatment"),
  petShampoo: leafId("Veterinary Medicals", "Pet Medicated Shampoo"),
  petJoint: leafId("Veterinary Medicals", "Pet Joint Supplements"),
  cattle: leafId("Veterinary Medicals", "Cattle Livestock Medicine"),
  poultry: leafId("Veterinary Medicals", "Poultry Avian Medicine"),
  aquaculture: leafId("Veterinary Medicals", "Aquaculture Fish Medicine"),
  vetSurgical: leafId("Veterinary Medicals", "Veterinary Surgical Kit"),
  churna: leafId("Ayurvedic", "Ayurvedic Churna"),
  asava: leafId("Ayurvedic", "Ayurvedic Asava Arishta"),
  kashayam: leafId("Ayurvedic", "Ayurvedic Kashayam"),
  lehyam: leafId("Ayurvedic", "Ayurvedic Lehyam"),
  medicatedOil: leafId("Ayurvedic", "Ayurvedic Medicated Oil"),
  homeoDilution: leafId("Homeopathy", "Homeopathic Dilutions"),
  homeoTincture: leafId("Homeopathy", "Homeopathic Mother Tinctures"),
  homeoBiochemic: leafId("Homeopathy", "Homeopathic Biochemic Salts"),
  siddha: leafId("Siddha Unani", "Siddha Medicine"),
  unani: leafId("Siddha Unani", "Unani Medicine"),
  bandage: leafId("First Aid", "Adhesive Bandages"),
  crepe: leafId("First Aid", "Crepe Bandage"),
  gauze: leafId("First Aid", "Sterile Gauze Roll"),
  cotton: leafId("First Aid", "Absorbent Surgical Cotton"),
  antiseptic: leafId("First Aid", "Antiseptic Liquid"),
  povidone: leafId("First Aid", "Povidone-Iodine Ointment"),
  bpMonitor: leafId("Medical Devices", "Blood Pressure Monitor"),
  glucometer: leafId("Medical Devices", "Glucometer"),
  glucoseStrips: leafId("Medical Devices", "Blood Glucose Test Strips"),
  lancets: leafId("Medical Devices", "Glucose Lancets"),
  oximeter: leafId("Medical Devices", "Pulse Oximeter"),
  thermometer: leafId("Medical Devices", "Digital Thermometer"),
  irThermometer: leafId("Medical Devices", "Infrared Thermometer"),
  nebulizer: leafId("Medical Devices", "Nebulizer Machine"),
  vaporizer: leafId("Medical Devices", "Steam Vaporizer"),
  cpap: leafId("Medical Devices", "CPAP Machine"),
  oxygen: leafId("Medical Devices", "Oxygen Concentrator"),
  knee: leafId("Orthopedic Supports", "Knee Cap Support"),
  lumbar: leafId("Orthopedic Supports", "Lumbar Back Belt"),
  cervical: leafId("Orthopedic Supports", "Cervical Collar"),
  ankle: leafId("Orthopedic Supports", "Ankle Binder"),
  wheelchair: leafId("Orthopedic Supports", "Wheelchair"),
  walkingStick: leafId("Orthopedic Supports", "Walking Stick"),
  syringe: leafId("Surgical Consumables", "Disposable Syringes"),
  penNeedle: leafId("Surgical Consumables", "Insulin Pen Needles"),
  gloves: leafId("Surgical Consumables", "Surgical Gloves"),
  n95: leafId("Surgical Consumables", "N95 Surgical Masks"),
  adultDiaper: leafId("Surgical Consumables", "Adult Diapers"),
  underpads: leafId("Surgical Consumables", "Hospital Underpads"),
  herbalSoap: leafId("OTC Wellness", "OTC Herbal Soap"),
  herbalShampoo: leafId("OTC Wellness", "OTC Herbal Shampoo"),
  herbalToothpaste: leafId("OTC Wellness", "OTC Herbal Toothpaste"),
  balm: leafId("OTC Wellness", "Pain Relief Balm"),
  spray: leafId("OTC Wellness", "Pain Relief Spray"),
  antacidLiquid: leafId("OTC Wellness", "Antacid Liquid"),
  otcCoughDrops: leafId("OTC Wellness", "OTC Cough Drops"),
  nicotineGum: leafId("De-Addiction", "Nicotine Gum"),
  nicotineLozenge: leafId("De-Addiction", "Nicotine Lozenges"),
  nicotinePatch: leafId("De-Addiction", "Nicotine Transdermal Patch"),
  whey: leafId("Clinical Nutrition", "Whey Protein Supplement"),
  massGainer: leafId("Clinical Nutrition", "Mass Gainer Supplement"),
  amino: leafId("Clinical Nutrition", "Amino Acid Supplement"),
  fmtGeneral: leafId("Pharmacy Format", "General Allopathic Pharmacy"),
  fmtHospital: leafId("Pharmacy Format", "Hospital-Attached 24x7 Pharmacy"),
  fmtSpecialty: leafId("Pharmacy Format", "ENT Eye Dental Specialty Pharmacy"),
  fmtVeterinary: leafId("Pharmacy Format", "Dedicated Veterinary Pharmacy"),
  fmtAyush: leafId("Pharmacy Format", "AYUSH Dispensary"),
  fmtDevices: leafId("Pharmacy Format", "Surgical Devices Store"),
};

/**
 * Name rules, most specific first — the first regex that matches the listing name wins.
 * Anchored keywords only (\\y word boundary) so "Calpol" is not caught by "cold".
 */
const NAME_RULES = [
  // paediatric products before the adult forms they are named after
  [String.raw`\y(paediatric|pediatric|calpol|gripe water|baby drops & oral relief|baby medicines)\y`, L.pediatricFever],
  [String.raw`\y(paediatric|pediatric) (cough)\y`, L.pediatricCough],
  [String.raw`\y(paediatric|pediatric) antibiotic\y`, L.pediatricAntibiotic],
  [String.raw`\yrash cream\y`, L.antibacterialOint],
  [String.raw`\ycough syrup\y`, L.cough],
  [String.raw`\y(expectorant)\y`, L.cough],
  // de-addiction before general lozenges/gum
  [String.raw`\ynicotine\y`, L.nicotinePatch],
  // devices before the drug words they carry
  [String.raw`\y(bp|blood pressure) monitor\y`, L.bpMonitor],
  [String.raw`\y(glucometer|blood glucose meter)\y`, L.glucometer],
  [String.raw`\y(glucose|sugar) (test )?strips?\y`, L.glucoseStrips],
  [String.raw`\y(lancets?)\y`, L.lancets],
  [String.raw`\y(oximeter)\y`, L.oximeter],
  [String.raw`\yinfrared thermometer\y`, L.irThermometer],
  [String.raw`\y(forehead|digital) thermometer\y`, L.thermometer],
  [String.raw`\ynebulizer\y`, L.nebulizer],
  [String.raw`\y(vaporizer|steam inhaler)\y`, L.vaporizer],
  [String.raw`\ycpap\y`, L.cpap],
  [String.raw`\yoxygen concentrator\y`, L.oxygen],
  // orthopaedic supports
  [String.raw`\yknee\y`, L.knee],
  [String.raw`\ylumbar\y`, L.lumbar],
  [String.raw`\ycervical\y`, L.cervical],
  [String.raw`\yankle\y`, L.ankle],
  [String.raw`\ywheelchair\y`, L.wheelchair],
  [String.raw`\ywalking (stick|cane)\y`, L.walkingStick],
  // consumables
  [String.raw`\y(insulin pen needle)\y`, L.penNeedle],
  [String.raw`\ysyringes?\y`, L.syringe],
  [String.raw`\ysurgical gloves?\y`, L.gloves],
  [String.raw`\y(n95|surgical mask)\y`, L.n95],
  [String.raw`\yadult diaper`, L.adultDiaper],
  [String.raw`\y(underpad|maternity pad)\y`, L.underpads],
  // first aid
  [String.raw`\y(adhesive bandage|band-?aid|bandage pack|hydrocolloid|first aid kit)\y`, L.bandage],
  [String.raw`\ycrepe bandage\y`, L.crepe],
  [String.raw`\ygauze\y`, L.gauze],
  [String.raw`\y(surgical )?cotton\y`, L.cotton],
  [String.raw`\y(antiseptic liquid|dettol)\y`, L.antiseptic],
  [String.raw`\y(antiseptic (cream|ointment))\y`, L.povidone],
  [String.raw`\y(hand ?wash|hand sanitizer|sanitizer)\y`, L.antiseptic],
  [String.raw`\y(migraine)\y`, L.balm],
  [String.raw`\ypovidone\y`, L.povidone],
  // general medicine
  [String.raw`\y(paracetamol|acetaminophen|dolo|calpol 650)\y`, L.fever],
  [String.raw`\y(ibuprofen|diclofenac|aceclofenac|naproxen|nsaid)\y`, L.nsaid],
  [String.raw`\y(cetirizine|levocetirizine|loratadine|fexofenadine|antihistamine|anti-?allergic)\y`, L.antihistamine],
  [String.raw`\y(antacid|omeprazole|pantoprazole|rabeprazole|acidity|gas relief)\y`, L.antacid],
  [String.raw`\y(laxative|lactulose|isabgol)\y`, L.laxative],
  [String.raw`\y(anti-?diarrh|ors|loperamide|oral rehydration)\y`, L.ors],
  [String.raw`\y(cold|decongestant|blocked nose|runny nose)\y`, L.cold],
  [String.raw`\y(antibiotic|amoxicillin|azithromycin|cephalosporin)\y`, L.antibiotic],
  [String.raw`\y(antiviral|oseltamivir)\y`, L.antiviral],
  [String.raw`\y(antifungal|fluconazole|clotrimazole)\y`, L.antifungal],
  // chronic care
  [String.raw`\y(metformin|glimepiride|anti-?diabetic)\y`, L.oralAntidiabetic],
  [String.raw`\yinsulin pen\y`, L.insulinPen],
  [String.raw`\yinsulin\y`, L.insulinVial],
  [String.raw`\y(atorvastatin|rosuvastatin|statin)\y`, L.statin],
  [String.raw`\y(amlodipine|telmisartan|losartan|ramipril|antihypertensive)\y`, L.antihypertensive],
  [String.raw`\y(blood thinner|clopidogrel|warfarin|ecosprin)\y`, L.thinner],
  [String.raw`\y(salbutamol|inhaler|levolin)\y`, L.inhaler],
  [String.raw`\y(respule|budesonide)\y`, L.respule],
  [String.raw`\y(thyroid|thyroxine|levothyroxine)\y`, L.thyroid],
  [String.raw`\y(epilepsy|antiepileptic|levetiracetam)\y`, L.epilepsy],
  [String.raw`\y(psychiatry|antidepressant|antipsychotic)\y`, L.psychiatry],
  [String.raw`\y(urinary|kidney)\y`, L.urology],
  [String.raw`\y(liver|hepatoprotective)\y`, L.hepatology],
  [String.raw`\y(arthritis|glucosamine|chondroitin)\y`, L.arthritis],
  // ENT
  [String.raw`\year (wax|drops)`, L.earWax],
  [String.raw`\y(nasal (spray|decongestant))\y`, L.nasalSpray],
  [String.raw`\y(saline (nasal|nose))\y`, L.salineNasal],
  [String.raw`\y(lozenges?|throat drops?)\y`, L.lozenge],
  [String.raw`\ygargle\y`, L.gargle],
  // eye / dental
  [String.raw`\y(eye drops?)\y`, L.eyeLubricating],
  [String.raw`\y(mouth ulcer)\y`, L.mouthUlcer],
  [String.raw`\y(desensiti[sz]ing toothpaste)\y`, L.desensitizing],
  [String.raw`\y(gum paint)\y`, L.gumPaint],
  // dermatology
  [String.raw`\y(anti-?fungal (skin )?cream)\y`, L.fungalCream],
  [String.raw`\y(anti-?bacterial ointment)\y`, L.antibacterialOint],
  [String.raw`\y(acne gel)\y`, L.acneGel],
  [String.raw`\y(eczema|psoriasis)\y`, L.eczema],
  [String.raw`\yminoxidil\y`, L.minoxidil],
  [String.raw`\y(ketoconazole|anti-?dandruff)\y`, L.antidandruff],
  [String.raw`\y(syndet|medicated soap)\y`, L.syndetSoap],
  [String.raw`\y(sunscreen|spf)\y`, L.sunscreen],
  [String.raw`\y(retinol)\y`, L.retinol],
  [String.raw`\y(pigmentation)\y`, L.pigmentation],
  // women health
  [String.raw`\y(prenatal|folic acid)\y`, L.prenatal],
  [String.raw`\y(contraceptive|birth control|i-?pill)\y`, L.contraceptive],
  [String.raw`\ypregnancy test\y`, L.pregnancyKit],
  [String.raw`\yovulation\y`, L.ovulationKit],
  // ayurvedic / homeopathy / siddha
  [String.raw`\y(churna)\y`, L.churna],
  [String.raw`\y(ashwagandha|triphala)\y`, L.churna],
  [String.raw`\y(tulsi drops?)\y`, L.kashayam],
  [String.raw`\y(asava|arishta)\y`, L.asava],
  [String.raw`\y(kashayam)\y`, L.kashayam],
  [String.raw`\y(lehyam|chyawanprash)\y`, L.lehyam],
  [String.raw`\y(thailam|ayurvedic oil)\y`, L.medicatedOil],
  [String.raw`\y(mother tincture)\y`, L.homeoTincture],
  [String.raw`\y(biochemic)\y`, L.homeoBiochemic],
  [String.raw`\y(homeopath)` , L.homeoDilution],
  [String.raw`\y(siddha)\y`, L.siddha],
  [String.raw`\yunani\y`, L.unani],
  // OTC wellness
  [String.raw`\y(herbal soap)\y`, L.herbalSoap],
  [String.raw`\y(pain relief balm|balm)\y`, L.balm],
  [String.raw`\y(pain relief spray)\y`, L.spray],
  [String.raw`\y(antacid liquid|digestive liquid)\y`, L.antacidLiquid],
  [String.raw`\y(toothpaste)\y`, L.herbalToothpaste],
  // clinical nutrition
  [String.raw`\y(whey|protein (isolate|powder|supplement)|protein shake)\y`, L.whey],
  [String.raw`\y(mass gainer)\y`, L.massGainer],
  [String.raw`\y(complan|horlicks|protinex|health drink|nutrition (drink|powder))\y`, L.whey],
  [String.raw`\y(amino acid|bcaa)\y`, L.amino],
  // vitamins / supplements last: they are the broad bucket
  [String.raw`\y(multivitamin|multivit)\y`, L.rxMultivit],
  [String.raw`\yvitamin c\y`, L.rxMultivit],
  [String.raw`\yvitamin d3?\y`, L.rxMultivit],
  [String.raw`\y(calcium|magnesium)\y`, L.rxMultivit],
  [String.raw`\y(omega-?3|fish oil)\y`, L.rxMultivit],
  [String.raw`\ycollagen\y`, L.rxMultivit],
  [String.raw`\yprobiotic\y`, L.rxMultivit],
  [String.raw`\y(gummies?)\y`, L.rxMultivit],
  [String.raw`\y(ashwagandha|biotin|tulsi|immunity)\y`, L.rxMultivit],
  [String.raw`\y(weighting? scale)\y`, L.bpMonitor],
];

/**
 * Legacy `catalog.products.category` label → leaf. Only labels the workbook genuinely covers get a
 * target: `Condoms`, `Lubricants`, `Korean Skincare` and the bare SPF/moisturizer labels have no
 * v2 node, so those listings keep their label and are reported as out of scope.
 */
const LABEL_RULES = [
  ["Adult Diapers", L.adultDiaper],
  ["Ayurvedic Oils", L.medicatedOil],
  ["Ayurvedic Tablets", L.churna],
  ["Baby Medicines", L.pediatricFever],
  ["Baby Medicines — Annai Pharmacy", L.pediatricFever],
  ["Bandages & Plasters", L.bandage],
  ["Health Mixes", L.whey],
  ["Paracetamol", L.fever],
  ["BP Monitors", L.bpMonitor],
  ["Multivitamins", L.rxMultivit],
  ["Support & Braces", L.knee],
  ["Baby Nutrition", L.pediatricFever],
  ["Protein Shakes", L.whey],
  ["✨ Korean Skincare", L.sunscreen],
  ["💊 Immunity Gummies", L.rxMultivit],
  ["🧴 Pharma Wellness Corner", L.rxMultivit],
  ["🩹 First Aid SOS", L.bandage],
  ["ph-wellness", L.rxMultivit],
  ["ph-sos", L.bandage],
  ["ph-beauty", L.sunscreen],
  ["Vitamins & Supplements", L.rxMultivit],
  ["Personal Care", L.antiseptic],
  ["Medicines & Rx", L.fever],
];

// ---------------------------------------------------------------- store formats
// The workbook's Pharmacy Format root names how each PHARMA store trades; the store pointer and its
// category chips follow that format instead of the legacy `cat_devices` / `cat_medicines` pointers.
const STORE_FORMATS = [
  ["CareFirst Meds", L.fmtGeneral],
  ["City Medico", L.fmtGeneral],
  ["Faazio Health Pharmacy", L.fmtGeneral],
  ["GreenLeaf Chemists", L.fmtGeneral],
  ["MediTrust Pharmacy", L.fmtSpecialty],
  ["Wellness Plus Pharmacy", L.fmtSpecialty],
  ["Annai Pharmacy", L.fmtGeneral],
  ["Maruthi Medicals", L.fmtGeneral],
  ["Sri Venkateswara Pharmacy", L.fmtGeneral],
  ["Vasan Medicals", L.fmtGeneral],
];

const leafName = new Map(leaves.map((l) => [l.id, l.sub]));
const rootName = new Map(roots.map((r) => [r.id, r.name]));
const assertLeaf = (id, where) => {
  if (!leafName.has(id)) throw new Error(`${where}: target ${id} is not a leaf of the workbook`);
};

// ---------------------------------------------------------------- emit
const lines = [];
const push = (...xs) => lines.push(...xs);

push(
  "-- 0168_pharma_taxonomy_v2.sql — replace the whole PHARMA category tree with the final pharma taxonomy",
  `-- (pharma_atomic_taxonomy_v2.xlsx: ${roots.length} roots / ${leaves.length} leaves, with the GST category +`,
  "-- rate of every leaf) and re-map every PHARMA listing and store onto it.",
  "--",
  "-- GENERATED — do not hand-edit. Regenerate with:",
  "--   node scripts/gen-pharma-taxonomy-migration.mjs",
  "--",
  "-- What this does, in order:",
  `--   1. upsert the ${roots.length} v2 roots (${roots.filter((r) => !NON_PRODUCT_ROOTS.has(r.name)).length} product roots on the home rail,`,
  `--      ${NON_PRODUCT_ROOTS.size} catalogue roots — store formats + fulfilment rules — off it)`,
  `--   2. upsert the ${leaves.length} v2 leaves with search_query + show_on_home_rail = false`,
  "--   3. write tax.category_gst_rates for every leaf, keyed to the workbook's GST slug",
  "--   4. rebuild the PHARMA curated header list as the v2 tree",
  "--   5. retire every legacy PHARMA node (soft delete) and drop its GST row",
  "--   6. re-map every live PHARMA listing: name rules, then legacy label rules; unmatched listings",
  "--      keep their label and lose the stale link (reported by diagnostics/pharma-v2-out-of-scope.sql)",
  "--   7. point every PHARMA store at its Pharmacy Format leaf",
  "--   8. never leave a live listing pointing at a retired node",
  "--",
  "-- Idempotent: re-running it converges (upserts + set-based re-map).",
  "-- Rollback (single statement each, run in this order):",
  "--   update taxonomy.categories set is_active = true, deleted_at = null, delete_reason = ''",
  "--    where app='PHARMA' and id not like 'cat\\_ph2\\_%' and id not like 'sub\\_ph2\\_%';",
  "--   update catalog.products set taxonomy_category_id = null where app='PHARMA';",
  "--   delete from taxonomy.category_headers where header='PHARMA'",
  "--    and category_id in (select id from taxonomy.categories where app='PHARMA' and (id like 'cat\\_ph2\\_%' or id like 'sub\\_ph2\\_%'));",
  "--   delete from taxonomy.categories where app='PHARMA' and (id like 'cat\\_ph2\\_%' or id like 'sub\\_ph2\\_%');",
  "--   -- store pointers and category chips are restored from 0118/0120 by re-running them.",
  "--",
  "-- Apply after 0167_category_rail_image.sql.",
  "",
  "begin;",
  "",
  `-- ============================================================ 1. the v2 roots (${roots.length})`,
  "insert into taxonomy.categories",
  "  (id, app, name, slug, parent_id, search_query, is_active, sort_order, show_on_home_rail,",
  "   created_by, updated_by, price_tier_set)",
  "values",
);

roots.forEach((r, i) => {
  const onRail = !NON_PRODUCT_ROOTS.has(r.name);
  const q = r.name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
  push(
    `  (${sql(r.id)}, 'PHARMA'::app_brand, ${sql(r.name)}, ${sql(slug(r.name))}, null, ${sql(q)}, true, ${i + 1}, ${onRail}, ${sql(MIG)}, ${sql(MIG)}, 'standard')${i === roots.length - 1 ? "" : ","}`,
  );
});
push(
  "on conflict (id) do update set",
  "  name = excluded.name, slug = excluded.slug, parent_id = excluded.parent_id,",
  "  search_query = excluded.search_query, is_active = true, sort_order = excluded.sort_order,",
  "  show_on_home_rail = excluded.show_on_home_rail, deleted_at = null, delete_reason = '',",
  `  updated_at = now(), updated_by = ${sql(MIG)};`,
  "",
  `-- ============================================================ 2. the v2 leaves (${leaves.length})`,
  "insert into taxonomy.categories",
  "  (id, app, name, slug, parent_id, search_query, is_active, sort_order, show_on_home_rail,",
  "   created_by, updated_by, price_tier_set)",
  "values",
);

leaves.forEach((l, i) => {
  const siblings = leaves.filter((x) => x.parentId === l.parentId);
  const order = siblings.indexOf(l) + 1;
  const q = l.sub.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
  push(
    `  (${sql(l.id)}, 'PHARMA'::app_brand, ${sql(l.sub)}, ${sql(slug(l.sub))}, ${sql(l.parentId)}, ${sql(q)}, true, ${order}, false, ${sql(MIG)}, ${sql(MIG)}, 'standard')${i === leaves.length - 1 ? "" : ","}`,
  );
});
push(
  "on conflict (id) do update set",
  "  name = excluded.name, slug = excluded.slug, parent_id = excluded.parent_id,",
  "  search_query = excluded.search_query, is_active = true, sort_order = excluded.sort_order,",
  "  show_on_home_rail = false, deleted_at = null, delete_reason = '',",
  `  updated_at = now(), updated_by = ${sql(MIG)};`,
  "",
  "-- ============================================================ 3. GST per leaf (tax.category_gst_rates)",
  "insert into tax.category_gst_rates (category_id, gst_rate_pct, gst_rate_category_id, is_active, updated_by)",
  "values",
);
leaves.forEach((l, i) => {
  push(
    `  (${sql(l.id)}, ${l.gstRate}, ${sql(l.gstSlug)}, true, ${sql(MIG)})${i === leaves.length - 1 ? "" : ","}`,
  );
});
push(
  "on conflict (category_id) do update set",
  "  gst_rate_pct = excluded.gst_rate_pct, gst_rate_category_id = excluded.gst_rate_category_id,",
  `  is_active = true, updated_at = now(), updated_by = ${sql(MIG)};`,
  "",
  "-- ============================================================ 4. PHARMA header list = the v2 tree",
  "delete from taxonomy.category_headers where header = 'PHARMA'",
  "  and category_id in (select id from taxonomy.categories where app = 'PHARMA'",
  "    and id not like E'cat\\\\_ph2\\\\_%' and id not like E'sub\\\\_ph2\\\\_%');",
  "insert into taxonomy.category_headers (category_id, header)",
  "select id, 'PHARMA' from taxonomy.categories where app = 'PHARMA'",
  "  and (id like E'cat\\\\_ph2\\\\_%' or id like E'sub\\\\_ph2\\\\_%')",
  "on conflict do nothing;",
  "",
  "-- ============================================================ 5. retire the legacy PHARMA tree",
  "update taxonomy.categories",
  "   set is_active = false, deleted_at = now(), delete_reason = 'replaced by pharma taxonomy v2 (0168)',",
  "       show_on_home_rail = false, updated_at = now(), updated_by = 'migration:0168'",
  " where app = 'PHARMA' and deleted_at is null",
  "   and id not like E'cat\\\\_ph2\\\\_%' and id not like E'sub\\\\_ph2\\\\_%';",
  "delete from tax.category_gst_rates g using taxonomy.categories c",
  " where g.category_id = c.id and c.app = 'PHARMA'",
  "   and c.id not like E'cat\\\\_ph2\\\\_%' and c.id not like E'sub\\\\_ph2\\\\_%';",
  "",
  "-- ============================================================ 6. re-map every PHARMA listing",
  "-- Stale links into the retired tree are cleared first; the rules below are the only source of the",
  "-- new link, so a listing the workbook cannot place stays honestly unlinked rather than mislabelled.",
  "update catalog.products p",
  "   set taxonomy_category_id = null, updated_at = now()",
  "  from taxonomy.categories c",
  " where p.app = 'PHARMA'::app_brand and p.taxonomy_category_id = c.id",
  "   and c.app = 'PHARMA' and c.deleted_at is not null;",
  "",
  "-- name rules (first match wins, most specific first)",
);
NAME_RULES.forEach(([pattern, leaf], i) => {
  assertLeaf(leaf, `NAME_RULES[${i}] ${pattern}`);
  push(
    "update catalog.products p",
    `   set category = ${sql(leafName.get(leaf))}, taxonomy_category_id = ${sql(leaf)}, updated_at = now()`,
    " where p.app = 'PHARMA'::app_brand and p.deleted_at is null",
    "   and p.taxonomy_category_id is null",
    `   and p.name ~* ${sql(pattern)};`,
    "",
  );
});
push("-- legacy label rules (only for listings no name rule placed)");
LABEL_RULES.forEach(([label, leaf], i) => {
  assertLeaf(leaf, `LABEL_RULES[${i}] ${label}`);
  push(
    "update catalog.products p",
    `   set category = ${sql(leafName.get(leaf))}, taxonomy_category_id = ${sql(leaf)}, updated_at = now()`,
    " where p.app = 'PHARMA'::app_brand and p.deleted_at is null",
    "   and p.taxonomy_category_id is null",
    `   and p.category = ${sql(label)};`,
    "",
  );
});
push(
  "-- ============================================================ 7. re-map every PHARMA store",
  "-- The store's category chip is its Pharmacy Format; the legacy cat_devices / cat_medicines pointers",
  "-- are replaced by the matching format leaf.",
  "update directory.stores s",
  "   set seller_category_id = m.format_id, categories = array[m.format_name]::text[], updated_at = now()",
  "  from (values",
);
STORE_FORMATS.forEach(([store, fmt], i) => {
  assertLeaf(fmt, `STORE_FORMATS ${store}`);
  push(
    `    (${sql(store)}, ${sql(fmt)}, ${sql(leafName.get(fmt))})${i === STORE_FORMATS.length - 1 ? "" : ","}`,
  );
});
push(
  "  ) as m(store_name, format_id, format_name)",
  " where s.app = 'PHARMA'::app_brand and s.name = m.store_name",
  "   and (s.seller_category_id, s.categories) is distinct from (m.format_id, array[m.format_name]::text[]);",
  "",
  "-- ============================================================ 8. no live listing may point at a retired node",
  "update catalog.products p",
  "   set taxonomy_category_id = null, updated_at = now()",
  "  from taxonomy.categories c",
  " where p.app = 'PHARMA'::app_brand and p.taxonomy_category_id = c.id",
  "   and c.app = 'PHARMA' and c.deleted_at is not null;",
  "",
  "commit;",
  "",
);

writeFileSync(outPath, lines.join("\n"));

// ---------------------------------------------------------------- integrity report
const total = data.length;
const onRail = roots.filter((r) => !NON_PRODUCT_ROOTS.has(r.name)).length;
console.log(`roots: ${roots.length} (${onRail} on the home rail), leaves: ${total}`);
console.log(`GST slugs: ${[...new Set(data.map((r) => r.gstSlug))].join(", ")}`);
console.log(`name rules: ${NAME_RULES.length}, label rules: ${LABEL_RULES.length}, store formats: ${STORE_FORMATS.length}`);
console.log(`wrote ${path.relative(root, outPath)} (${lines.length} lines)`);
