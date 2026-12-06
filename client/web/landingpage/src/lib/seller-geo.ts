import type { DistrictRow, StateRow } from "./gateway-client";

/**
 * Resolve a pinned shop to a state + district code using the gateway's active district master.
 *
 * This is the web twin of the mobile app's `services/serviceability` matching: the reverse-geocoded
 * state and district names are folded and matched against the real master rows returned by
 * `GET /public/geo/states` and `GET /public/geo/districts`. Only a name that actually matches a master
 * row produces a code — an unmatched pin returns `null` so the form reveals its state/district pickers
 * instead of submitting a code the gateway would reject. No coordinates leave the browser for this step.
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

/**
 * Match the pinned state name (or a state code the picker already returned) against the master list.
 * Exported so the form can pre-filter its district picker to the pinned state when the district itself
 * could not be matched.
 */
export function matchShopState(input: ShopAreaInput, states: StateRow[]): StateRow | null {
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

/**
 * `null` means the pinned shop carries no district name that matches the master for its state — the
 * form must then ask the user for the exact district (`matchShopState` still supplies the state).
 */
export function resolveShopArea(
  input: ShopAreaInput,
  states: StateRow[],
  districts: DistrictRow[],
): ShopArea | null {
  if (input.latitude == null || input.longitude == null) return null;
  if (states.length === 0) return null;
  const state = matchShopState(input, states);
  if (!state) return null;
  const scoped = districts.filter((district) => district.stateCode === state.stateCode);
  const district = matchDistrictByName(input, scoped);
  if (!district) return null;
  return {
    stateCode: state.stateCode,
    stateName: state.name,
    districtCode: district.districtCode,
    districtName: district.name,
  };
}
