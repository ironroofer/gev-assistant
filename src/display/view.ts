/** Display-only view checks for unmodified GEV v0.4.0 embed mode. */

export const LAYER_TOKENS: Record<string, string> = {
  "air-quality": "4",
  "ais-live-vessels": "a",
  "alpr-cameras": "p",
  "bhote-koshi-2026": "h",
  "bhote-koshi-locator": "z",
  bikeshare: "b",
  cctv: "c",
  directions: "n",
  "drone-airspace": "8",
  earthquakes: "e",
  "fire-perimeters": "2",
  flights: "f",
  "gnss-integrity": "3",
  "local-dams": "q",
  "local-datacenters": "d",
  "local-firms": "w",
  military: "m",
  "military-awareness": "g",
  "military-installations": "i",
  news: "00",
  radio: "r",
  rail: "02",
  "recent-imagery": "1",
  "rocket-launches": "x",
  "s2-ghostmaps": "5",
  satellites: "s",
  "sea-marks": "6",
  shipwrecks: "01",
  "ski-pistes": "7",
  "street-level": "0",
  "telegeography-submarine-cables": "u",
  traffic: "t",
  transit: "j",
  "weather-cyclones": "y",
  "weather-lightning": "l",
  "weather-radar": "v",
  "weather-satellite": "o",
  "wildlife-sightings": "9",
  wind: "k",
};

export const REGISTERED_LAYER_IDS = Object.freeze(Object.keys(LAYER_TOKENS));

const STYLES = new Set(["normal", "retro", "surveillance", "thermal", "anime", "noir"]);
const STYLE_URL: Record<string, string> = {
  normal: "normal",
  retro: "crt",
  surveillance: "nvg",
  thermal: "flir",
  anime: "anime",
  noir: "noir",
};
const MAPS = new Set(["photoreal", "bing-aerial", "bing-labels", "esri-imagery", "osm"]);
const FOLLOW_KINDS = new Set(["aircraft", "military_aircraft", "satellite"]);
const FOLLOW_LAYER: Record<string, string> = {
  aircraft: "flights",
  military_aircraft: "military",
  satellite: "satellites",
};
const ANNOTATION_TYPES = new Set(["pin", "highlight", "area", "arrow", "route", "label"]);
const ANNOTATION_COLORS = new Set(["primary", "amber", "cyan", "green", "red"]);
const STREET_PROVIDERS = new Set(["google", "mapillary", "kartaview", "panoramax"]);
const TRACKING_ID = /^[0-9a-z~_-]{1,16}$/;
const VIEW_KEYS = new Set([
  "camera",
  "layers",
  "style",
  "map",
  "follow",
  "annotations",
  "street_level",
]);

export interface DisplayCamera {
  lat: number;
  lon: number;
  altitude_m: number;
  heading_deg: number;
  pitch_deg: number;
}

export interface DisplayAnnotation {
  type: string;
  target?: string;
  latitude?: number;
  longitude?: number;
  toLatitude?: number;
  toLongitude?: number;
  points?: Array<{ latitude: number; longitude: number }>;
  label?: string;
  color?: string;
}

export interface DisplayView {
  camera: DisplayCamera;
  layers: string[];
  style: string | null;
  map: string | null;
  follow: { kind: string; id: string; cockpit?: boolean } | null;
  annotations: DisplayAnnotation[];
  street_level: { provider?: string; lat: number; lon: number } | null;
}

export type ViewCheck = { ok: true; view: DisplayView } | { ok: false; error: string };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function annotationOf(input: unknown): DisplayAnnotation | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.type !== "string" || !ANNOTATION_TYPES.has(raw.type)) return null;
  const points = Array.isArray(raw.points)
    ? raw.points
        .slice(0, 12)
        .map((point) => {
          const item = point && typeof point === "object" ? (point as Record<string, unknown>) : {};
          return { latitude: item.latitude, longitude: item.longitude };
        })
        .filter(
          (point): point is { latitude: number; longitude: number } =>
            finite(point.latitude) &&
            Math.abs(point.latitude) <= 90 &&
            finite(point.longitude) &&
            Math.abs(point.longitude) <= 180,
        )
    : [];
  const latOk = finite(raw.latitude) && Math.abs(raw.latitude) <= 90;
  const lonOk = finite(raw.longitude) && Math.abs(raw.longitude) <= 180;
  const toLatOk = finite(raw.toLatitude) && Math.abs(raw.toLatitude) <= 90;
  const toLonOk = finite(raw.toLongitude) && Math.abs(raw.toLongitude) <= 180;
  const entry: DisplayAnnotation = { type: raw.type };
  if (typeof raw.target === "string" && raw.target.trim()) entry.target = raw.target.trim().slice(0, 200);
  if (latOk && lonOk) {
    entry.latitude = raw.latitude as number;
    entry.longitude = raw.longitude as number;
  }
  if (toLatOk && toLonOk) {
    entry.toLatitude = raw.toLatitude as number;
    entry.toLongitude = raw.toLongitude as number;
  }
  if (points.length >= 2) entry.points = points;
  if (typeof raw.label === "string" && raw.label.trim()) entry.label = raw.label.trim().slice(0, 120);
  if (typeof raw.color === "string" && ANNOTATION_COLORS.has(raw.color)) entry.color = raw.color;
  const placed =
    entry.target !== undefined ||
    entry.points !== undefined ||
    (entry.latitude !== undefined && entry.longitude !== undefined);
  return placed ? entry : null;
}

export function validateView(input: unknown): ViewCheck {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "A display view must be an object." };
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!VIEW_KEYS.has(key)) return { ok: false, error: `Display views cannot include ${key}.` };
  }
  const camera = raw.camera && typeof raw.camera === "object" ? (raw.camera as Record<string, unknown>) : null;
  if (!camera || !finite(camera.lat) || !finite(camera.lon)) {
    return { ok: false, error: "A view needs a camera lat and lon." };
  }
  if (Math.abs(camera.lat) > 90 || Math.abs(camera.lon) > 180) {
    return { ok: false, error: "Camera lat or lon is out of range." };
  }
  let style: string | null = null;
  if (raw.style !== undefined && raw.style !== null) {
    if (raw.style === "snow") style = "normal";
    else if (typeof raw.style === "string" && STYLES.has(raw.style)) style = raw.style;
    else return { ok: false, error: `Unknown view style: ${String(raw.style)}` };
  }
  let map: string | null = null;
  if (raw.map !== undefined && raw.map !== null) {
    if (typeof raw.map === "string" && MAPS.has(raw.map)) map = raw.map;
    else return { ok: false, error: `Unknown view map: ${String(raw.map)}` };
  }
  let follow: DisplayView["follow"] = null;
  if (raw.follow !== undefined && raw.follow !== null) {
    if (!raw.follow || typeof raw.follow !== "object") return { ok: false, error: "Follow must be an object." };
    const item = raw.follow as Record<string, unknown>;
    if (typeof item.kind !== "string" || !FOLLOW_KINDS.has(item.kind)) {
      return { ok: false, error: `Cannot follow a ${String(item.kind)}. Ships cannot be followed.` };
    }
    const id = String(item.id ?? "").trim().toLowerCase();
    if (!TRACKING_ID.test(id)) return { ok: false, error: "Follow id is not a tracking id." };
    if (item.cockpit === true && item.kind === "satellite") {
      return { ok: false, error: "A satellite has no cockpit view." };
    }
    follow = { kind: item.kind, id, ...(item.cockpit === true ? { cockpit: true } : {}) };
  }
  let street: DisplayView["street_level"] = null;
  if (raw.street_level !== undefined && raw.street_level !== null) {
    if (follow) return { ok: false, error: "A view cannot both follow an entity and open street-level photos." };
    if (!raw.street_level || typeof raw.street_level !== "object") {
      return { ok: false, error: "street_level must be an object." };
    }
    const item = raw.street_level as Record<string, unknown>;
    const provider = item.provider === undefined || item.provider === null ? undefined : String(item.provider);
    if (provider !== undefined && !STREET_PROVIDERS.has(provider)) {
      return { ok: false, error: `Unknown street-level source: ${provider}` };
    }
    if (provider === "google") {
      if (map !== null && map !== "photoreal") {
        return { ok: false, error: "google street-level imagery shows only on the photoreal map." };
      }
      map = "photoreal";
    }
    const lat = finite(item.lat) ? item.lat : camera.lat;
    const lon = finite(item.lon) ? item.lon : camera.lon;
    street = {
      ...(provider ? { provider } : {}),
      lat: round(clamp(lat, -90, 90), 5),
      lon: round(clamp(lon, -180, 180), 5),
    };
  }
  const requested = Array.isArray(raw.layers) ? raw.layers : [];
  if (requested.length > REGISTERED_LAYER_IDS.length) {
    return { ok: false, error: "Too many layers." };
  }
  const enabled = new Set<string>();
  for (const layer of requested) {
    if (typeof layer !== "string" || !LAYER_TOKENS[layer]) {
      return { ok: false, error: `Unknown layer: ${String(layer)}` };
    }
    enabled.add(layer);
  }
  if (follow) enabled.add(FOLLOW_LAYER[follow.kind]);
  if (street) enabled.add("street-level");
  const annotations = (Array.isArray(raw.annotations) ? raw.annotations : [])
    .slice(0, 24)
    .map(annotationOf)
    .filter((item): item is DisplayAnnotation => Boolean(item));
  if (Array.isArray(raw.annotations) && raw.annotations.length > 0 && annotations.length === 0) {
    return { ok: false, error: "No annotation could be placed." };
  }
  const altitude = finite(camera.altitude_m) ? camera.altitude_m : 800_000;
  const heading = finite(camera.heading_deg) ? camera.heading_deg : 0;
  const pitch = finite(camera.pitch_deg) ? camera.pitch_deg : -90;
  return {
    ok: true,
    view: {
      camera: {
        lat: round(clamp(camera.lat, -90, 90), 4),
        lon: round(clamp(camera.lon, -180, 180), 4),
        altitude_m: Math.round(clamp(altitude, 50, 20_000_000)),
        heading_deg: Math.round(heading) % 360,
        pitch_deg: Math.round(clamp(pitch, -90, 0)),
      },
      layers: REGISTERED_LAYER_IDS.filter((layer) => enabled.has(layer)),
      style,
      map,
      follow,
      annotations,
      street_level: street,
    },
  };
}

export function viewShareUrl(apiBase: string, view: DisplayView): string {
  const params = new URLSearchParams({
    v: "2",
    lat: view.camera.lat.toFixed(4),
    lon: view.camera.lon.toFixed(4),
    alt: String(view.camera.altitude_m),
    heading: String(view.camera.heading_deg),
    pitch: String(view.camera.pitch_deg),
    roll: "0",
  });
  if (view.style) params.set("style", STYLE_URL[view.style] ?? view.style);
  if (view.map) params.set("map", view.map);
  if (view.layers.length) {
    params.set(
      "l",
      REGISTERED_LAYER_IDS.filter((layer) => view.layers.includes(layer))
        .map((layer) => LAYER_TOKENS[layer])
        .join("."),
    );
  }
  const options: string[] = [];
  if (view.follow?.kind === "aircraft") options.push(`f.t.${view.follow.id}`);
  if (view.follow?.kind === "military_aircraft") options.push(`f.u.${view.follow.id}`);
  if (view.follow?.kind === "satellite") options.push(`s.t.${view.follow.id}`);
  if (options.length) params.set("lo", options.join("_"));
  if (view.street_level) {
    params.set(
      "sl",
      [view.street_level.provider ?? "", view.street_level.lat.toFixed(5), view.street_level.lon.toFixed(5)].join(","),
    );
  }
  if (view.annotations.length) {
    const encoded = JSON.stringify(view.annotations);
    if (encoded.length <= 6000) params.set("an", encoded);
  }
  return `${apiBase.replace(/\/$/, "")}/#${params.toString()}`;
}

export function embedUrl(apiBase: string): string {
  return `${apiBase.replace(/\/$/, "")}/?embed=1`;
}
