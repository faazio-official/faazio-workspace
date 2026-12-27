import type { BrowserContext } from "@playwright/test";

/**
 * Playwright-only Google Maps stub for story recording.
 *
 * The landing loader injects `https://maps.googleapis.com/maps/api/js?...&callback=__faazioMapsReady`.
 * This route answers that request with an honest, clearly labelled local test map (grid + "Local
 * Test Map · Pin Enabled") that implements the exact Maps JS API surface the picker calls
 * (`Map`, `Marker`, `Geocoder`, `AutocompleteSuggestion`, `AutocompleteSessionToken`, `Place`,
 * `event.addListener`, `importLibrary`). No application file is modified; the stub exists only for
 * the browser context that opts into it.
 *
 * Pin coordinates are Tiruchirappalli (Lalgudi), Tamil Nadu — the same district the seeded sellers
 * serve — and Geocoder answers with Tiruchirappalli district / 621216 so district matching is real.
 */

export const STUB_PIN = { lat: 10.8742, lng: 78.8205 };
export const STUB_DISTRICT_PLACE_ID = "ChIJLocalTestTiruchirappalli";

const STUB_SCRIPT = `(function () {
  var LALGUDI = ${JSON.stringify(STUB_PIN)};
  var DISTRICT_PLACE_ID = ${JSON.stringify(STUB_DISTRICT_PLACE_ID)};
  function LatLng(lat, lng) { this._lat = lat; this._lng = lng; }
  LatLng.prototype.lat = function () { return this._lat; };
  LatLng.prototype.lng = function () { return this._lng; };
  function toLatLng(p) {
    if (!p) return new LatLng(LALGUDI.lat, LALGUDI.lng);
    if (typeof p.lat === "function") return new LatLng(p.lat(), p.lng());
    return new LatLng(p.lat, p.lng);
  }

  function createMap(elj, opts) {
    if (!(this instanceof createMap)) return new createMap(elj, opts);
    this.el = elj;
    var c0 = opts && opts.center ? toLatLng(opts.center) : new LatLng(LALGUDI.lat, LALGUDI.lng);
    this.center = { lat: c0.lat(), lng: c0.lng() };
    this.zoom = (opts && opts.zoom) || 12;
    this.listeners = {};
    var self = this;
    elj.innerHTML = "";
    elj.style.position = "relative";
    elj.style.overflow = "hidden";
    elj.style.background = "#1b2430";
    elj.style.cursor = "crosshair";
    var grid = document.createElement("div");
    grid.setAttribute("data-maps-stub", "grid");
    grid.style.cssText = "position:absolute;inset:0;background-image:linear-gradient(#2c3a4b 1px,transparent 1px),linear-gradient(90deg,#2c3a4b 1px,transparent 1px);background-size:32px 32px;";
    elj.appendChild(grid);
    var badge = document.createElement("div");
    badge.textContent = "Local Test Map \\u00b7 Pin Enabled";
    badge.style.cssText = "position:absolute;left:10px;top:10px;z-index:3;padding:4px 10px;border-radius:999px;background:rgba(12,18,28,0.82);color:#f8fafc;font:600 12px/1.4 system-ui,sans-serif;letter-spacing:0.02em;";
    elj.appendChild(badge);
    var hint = document.createElement("div");
    hint.textContent = "Tiruchirappalli, Tamil Nadu \\u00b7 click or drag the pin";
    hint.style.cssText = "position:absolute;left:10px;bottom:10px;z-index:3;color:#cbd5e1;font:500 11px/1.4 system-ui,sans-serif;";
    elj.appendChild(hint);
    this.markerEl = null;
    this.marker = null;
    function movePin(x, y) {
      if (!self.marker) return;
      var rect = elj.getBoundingClientRect();
      var px = rect.width ? (x - rect.left) / rect.width : 0.5;
      var py = rect.height ? (y - rect.top) / rect.height : 0.5;
      var lat = LALGUDI.lat + (0.5 - py) * 0.08;
      var lng = LALGUDI.lng + (px - 0.5) * 0.08;
      self.marker._pos = new LatLng(lat, lng);
      self.marker._render();
    }
    elj.addEventListener("click", function (ev) {
      movePin(ev.clientX, ev.clientY);
      var cb = self.listeners["dragend"];
      if (cb) cb();
    });
  }
  createMap.prototype.setCenter = function () {};
  createMap.prototype.setZoom = function () {};
  createMap.prototype.panTo = function () {};

  function Marker(opts) {
    this.map = opts.map;
    this._pos = toLatLng(opts.position);
    this.draggable = !!opts.draggable;
    this.title = opts.title || "Shop pin";
    this.listeners = {};
    this.el = document.createElement("div");
    this.el.setAttribute("data-maps-stub", "marker");
    this.el.style.cssText = "position:absolute;z-index:2;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#e11d48;border:2px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.45);";
    if (this.map && this.map.el) {
      this.map.el.appendChild(this.el);
      this.map.marker = this;
    }
    this._render();
  }
  Marker.prototype._render = function () {
    if (!this.map || !this.map.el) return;
    var rect = this.map.el.getBoundingClientRect();
    var lat0 = this.map.center.lat, lng0 = this.map.center.lng;
    var px = 0.5 + (this._pos._lng - lng0) / 0.08;
    var py = 0.5 - (this._pos._lat - lat0) / 0.08;
    px = Math.max(0.05, Math.min(0.95, px));
    py = Math.max(0.05, Math.min(0.95, py));
    this.el.style.left = Math.round(px * 100) + "%";
    this.el.style.top = Math.round(py * 100) + "%";
    this.el.style.display = rect.width ? "block" : "block";
  };
  Marker.prototype.setPosition = function (p) {
    this._pos = toLatLng(p);
    this._render();
  };
  Marker.prototype.getPosition = function () { return this._pos; };
  // Keep the pin visually glued to the map centre for the picker's initial centre.
  var origMarker = Marker;
  function MarkerCtor(opts) {
    if (!(this instanceof MarkerCtor)) return new MarkerCtor(opts);
    var m = new origMarker(opts);
    m.map = opts.map;
    m._render();
    return m;
  }
  MarkerCtor.prototype = origMarker.prototype;

  function Geocoder() {}
  Geocoder.prototype.geocode = function (req) {
    var filtered = req && req.result_type === "administrative_area_level_3";
    var comps = [
      { long_name: "Lalgudi", short_name: "Lalgudi", longText: "Lalgudi", shortText: "Lalgudi", types: ["locality", "political"] },
      { long_name: "Tiruchirappalli", short_name: "Tiruchirappalli", longText: "Tiruchirappalli", shortText: "Tiruchirappalli", types: ["administrative_area_level_3", "political"] },
      { long_name: "Tiruchirappalli Division", short_name: "Tiruchirappalli Division", longText: "Tiruchirappalli Division", shortText: "Tiruchirappalli Division", types: ["administrative_area_level_2", "political"] },
      { long_name: "Tamil Nadu", short_name: "TN", longText: "Tamil Nadu", shortText: "TN", types: ["administrative_area_level_1", "political"] },
      { long_name: "India", short_name: "IN", longText: "India", shortText: "IN", types: ["country", "political"] },
      { long_name: "621216", short_name: "621216", longText: "621216", shortText: "621216", types: ["postal_code"] }
    ];
    var result = {
      place_id: DISTRICT_PLACE_ID,
      types: filtered ? ["administrative_area_level_3", "political"] : ["locality", "political"],
      formatted_address: "Lalgudi, Tiruchirappalli, Tamil Nadu 621216, India",
      address_components: filtered ? [comps[1]] : comps
    };
    return Promise.resolve({ results: [result] });
  };

  function AutocompleteSessionToken() {}
  function AutocompleteSuggestion() {}
  AutocompleteSuggestion.fetchAutocompleteSuggestions = function (request) {
    var input = String((request && request.input) || "").toLowerCase();
    var rows = [
      { id: "stub-lalgudi-bazaar", main: "Lalgudi Main Bazaar Road", secondary: "Lalgudi, Tiruchirappalli, Tamil Nadu 621216" },
      { id: "stub-tiruchirappalli", main: "Tiruchirappalli", secondary: "Tamil Nadu, India" }
    ];
    if (input.indexOf("lalgudi") === -1 && input.indexOf("bazaar") === -1) rows = [rows[1]];
    return Promise.resolve({
      suggestions: rows.map(function (r) {
        var pred = {
          placeId: r.id,
          text: r.main + ", " + r.secondary,
          mainText: { toString: function () { return r.main; } },
          secondaryText: { toString: function () { return r.secondary; } },
          toPlace: function () { return new Place({ id: r.id }); }
        };
        return { placePrediction: pred };
      })
    });
  };

  var COMPS = [
    { longText: "Lalgudi", shortText: "Lalgudi", types: ["locality", "political"] },
    { longText: "Tiruchirappalli", shortText: "Tiruchirappalli", types: ["administrative_area_level_3", "political"] },
    { longText: "Tiruchirappalli Division", shortText: "Tiruchirappalli Division", types: ["administrative_area_level_2", "political"] },
    { longText: "Tamil Nadu", shortText: "TN", types: ["administrative_area_level_1", "political"] },
    { longText: "India", shortText: "IN", types: ["country", "political"] },
    { longText: "621216", shortText: "621216", types: ["postal_code"] }
  ];
  function Place(opts) {
    this.id = opts && opts.id;
    this.location = new LatLng(LALGUDI.lat, LALGUDI.lng);
    this.formattedAddress = "Lalgudi, Tiruchirappalli, Tamil Nadu 621216, India";
    this.addressComponents = COMPS;
  }
  Place.prototype.fetchFields = function () { return Promise.resolve(this); };

  window.google = window.google || {};
  window.google.maps = {
    Marker: MarkerCtor,
    event: {
      addListener: function (instance, name, cb) {
        if (!instance) return;
        instance.listeners = instance.listeners || {};
        instance.listeners[name] = cb;
      }
    },
    importLibrary: function (name) {
      if (name === "maps") return Promise.resolve({ Map: createMap });
      if (name === "geocoding") return Promise.resolve({ Geocoder: Geocoder });
      if (name === "places") return Promise.resolve({ AutocompleteSuggestion: AutocompleteSuggestion, AutocompleteSessionToken: AutocompleteSessionToken, Place: Place });
      return Promise.resolve({});
    }
  };
  if (typeof window.__faazioMapsReady === "function") window.__faazioMapsReady();
})();`;

export async function installMapsStub(context: BrowserContext): Promise<void> {
  await context.route("https://maps.googleapis.com/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript; charset=utf-8",
      body: STUB_SCRIPT,
    });
  });
  await context.route("https://maps.gstatic.com/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "text/plain", body: "" });
  });
}
