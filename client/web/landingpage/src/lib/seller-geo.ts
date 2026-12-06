import type { DistrictRow, StateRow } from "./gateway-client";

/**
 * Resolve a pinned shop to a state + district code using the gateway's active district master.
 *
 * This is the web twin of the mobile app's `services/serviceability` matching: the reverse-geocoded
 * state and district names are folded and matched against the master, and when the names cannot be
 * matched the nearest district centroid in the matched state is used (bounded by
 * `MAX_CENTROID_KM`). No coordinates are sent to the gateway for this step — the master rows are
 * the coverage contract.
 */

export interface ShopArea {
  stateCode: string;
  stateName: string;
  districtCode: string;
  districtName: string;
}

export interface ShopAreaInput {
  stateName: string;
  districtName: string;
  latitude: number | null;
  longitude: number | null;
}

/** Bounded centroid fallback — matches `MAX_CENTROID_KM` in the mobile app. */
export const MAX_CENTROID_KM = 100;

const foldGeo = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[āáàâãäå]/g, "a")
    .replace(/[ēéèêë]/g, "e")
    .replace(/[īíìîï]/g, "i")
    .replace(/[ōóòôõö]/g, "o")
    .replace(/[ūúùûü]/g, "u")
    .replace(/ñ/g, "n")
    .replace(/[ṭ]/g, "t")
    .replace(/[ḍ]/g, "d")
    .replace(/[ṇ]/g, "n")
    .replace(/[ḷ]/g, "l")
    .replace(/[śṣ]/g, "s")
    .replace(/[ṛ]/g, "r")
    .replace(/ç/g, "c")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]/g, "")
    .replace(/pondicherry/g, "puducherry");

/** Collapses repeated letters so `Tiruchirappalli` matches `Tiruchirapalli`. */
const foldLoose = (value: string): string => foldGeo(value).replace(/(.)\1+/g, "$1");

function haversineKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function nearestCentroidDistrict(
  districts: DistrictRow[],
  origin: { latitude: number; longitude: number },
  maxKm: number = MAX_CENTROID_KM,
): DistrictRow | null {
  let best: DistrictRow | null = null;
  let bestKm = maxKm;
  for (const district of districts) {
    if (typeof district.latitude !== "number" || typeof district.longitude !== "number") continue;
    const km = haversineKm(origin, {
      latitude: district.latitude,
      longitude: district.longitude,
    });
    if (km < bestKm) {
      bestKm = km;
      best = district;
    }
  }
  return best;
}

function matchState(input: ShopAreaInput, states: StateRow[]): StateRow | null {
  const region = foldGeo(input.stateName);
  const regionLoose = foldLoose(input.stateName);
  if (!region) return null;
  const exact = states.find((state) => foldGeo(state.name) === region);
  if (exact) return exact;
  const loose = states.find((state) => foldLoose(state.name) === regionLoose);
  if (loose) return loose;
  return (
    states.find((state) => {
      const name = foldGeo(state.name);
      return (
        (name.length > 0 && region.includes(name)) ||
        (foldLoose(state.name).length > 0 && regionLoose.includes(foldLoose(state.name)))
      );
    }) ?? null
  );
}

function matchDistrictByName(input: ShopAreaInput, scoped: DistrictRow[]): DistrictRow | null {
  const name = foldGeo(input.districtName);
  const loose = foldLoose(input.districtName);
  if (!name) return null;
  const exact = scoped.find((district) => foldGeo(district.name) === name);
  if (exact) return exact;
  const looseMatch = scoped.find((district) => foldLoose(district.name) === loose);
  if (looseMatch) return looseMatch;
  return (
    [...scoped]
      .sort((a, b) => foldGeo(b.name).length - foldGeo(a.name).length)
      .find(
        (district) =>
          foldGeo(district.name).length > 0 &&
          (name.includes(foldGeo(district.name)) || loose.includes(foldLoose(district.name))),
      ) ?? null
  );
}

/** `null` means the pinned shop could not be matched to an active state + district. */
export function resolveShopArea(
  input: ShopAreaInput,
  states: StateRow[],
  districts: DistrictRow[],
): ShopArea | null {
  if (input.latitude == null || input.longitude == null) return null;
  if (states.length === 0) return null;
  const state = matchState(input, states);
  if (!state) return null;
  const scoped = districts.filter((district) => district.stateCode === state.stateCode);
  const district =
    matchDistrictByName(input, scoped) ??
    nearestCentroidDistrict(scoped, {
      latitude: input.latitude,
      longitude: input.longitude,
    });
  if (!district) return null;
  return {
    stateCode: state.stateCode,
    stateName: state.name,
    districtCode: district.districtCode,
    districtName: district.name,
  };
}
