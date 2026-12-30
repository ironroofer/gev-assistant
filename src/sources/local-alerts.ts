import { fetchWithTimeout } from "../http-util.ts";
import { cached, clearSourceCache, remember, SOURCE_UA } from "./cache.ts";

export const HOUSTON_URL = "https://cohweb.houstontx.gov/activeincidents/";
export const DALLAS_URL = "https://www.dallasopendata.com/resource/9fxf-t2tr.json?$limit=200";
export const AUSTIN_FIRE_URL =
  "https://data.austintexas.gov/resource/wpu4-x69d.json?$where=traffic_report_status='ACTIVE'&$limit=100";
export const AUSTIN_TRAFFIC_URL =
  "https://data.austintexas.gov/resource/dx9v-zd7x.json?$where=traffic_report_status='ACTIVE'&$limit=100";
export const SA_FIRE_REQUESTED_URL = "https://webapp3.sanantonio.gov/activefire/Fire.aspx";
export const SA_FIRE_URL = "https://webapp3.sanantonio.gov/activefireupdated/Fire.aspx";
export const SA_POLICE_URL = "https://webapp3.sanantonio.gov/policecalls/Calls.aspx";
/** Neutral example defaults. Override them in config under "alerts". */
export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  nws_state_area: "TX",
  nws_state_label: "Texas",
  nws_local_zones: [],
  nws_local_label: "the configured local zones",
};

export interface AlertSettings {
  /** Two-letter NWS state/area code used for the default (state-wide) scope. */
  nws_state_area: string;
  nws_state_label: string;
  /** NWS zone or county codes for scope=local, for example ["XXC001", "XXC002"]. Empty means not configured. */
  nws_local_zones: string[];
  nws_local_label: string;
}

export function nwsStateUrl(settings: AlertSettings): string {
  return "https://api.weather.gov/alerts/active?area=" + encodeURIComponent(settings.nws_state_area);
}

export function nwsLocalUrl(settings: AlertSettings): string {
  return "https://api.weather.gov/alerts/active?zone=" + settings.nws_local_zones.map(encodeURIComponent).join(",");
}
export const FEMA_ARCHIVE_URL =
  "https://www.fema.gov/api/open/v1/IpawsArchivedAlerts?$top=100&$orderby=sent%20desc";

export const POLL_MS = {
  houston: 5 * 60 * 1000,
  dallas: 2 * 60 * 1000,
  austin: 5 * 60 * 1000,
  sanAntonio: 5 * 60 * 1000,
  nws: 60 * 1000,
  fema: 15 * 60 * 1000,
} as const;

const STALE_MS = {
  dallas: 10 * 60 * 1000,
  austin: 15 * 60 * 1000,
  sanAntonio: 15 * 60 * 1000,
} as const;

export interface HomeCentre {
  label: string;
  latitude: number | null;
  longitude: number | null;
  radius_miles: number;
}

export interface FetchReply {
  ok: boolean;
  status: number;
  text: string;
  lastModified: string | null;
}

type FetchText = (
  url: string,
  accept: string,
  timeoutMs: number,
  postBody?: string,
) => Promise<FetchReply>;

interface DispatchCall {
  kind: string;
  location: string;
  crossStreet: string;
  time: string;
  detail: string;
  locationWithheld: boolean;
  lat?: number;
  lon?: number;
}

interface LoadedCalls {
  calls: DispatchCall[];
  note: string;
  dataTime: string | null;
  stale: boolean;
}

const disabled = new Map<string, string>();
let fetchText: FetchText = defaultFetch;

async function defaultFetch(
  url: string,
  accept: string,
  timeoutMs: number,
  postBody?: string,
): Promise<FetchReply> {
  const response = await fetchWithTimeout(
    url,
    {
      method: postBody ? "POST" : "GET",
      headers: {
        "user-agent": SOURCE_UA,
        accept,
        ...(postBody ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: postBody,
    },
    timeoutMs,
  );
  return {
    ok: response.ok,
    status: response.status,
    text: await response.text(),
    lastModified: response.headers.get("last-modified") ?? response.headers.get("x-soda2-truth-last-modified"),
  };
}

export function setLocalAlertFetch(next: FetchText | null): void {
  fetchText = next ?? defaultFetch;
}

export function resetLocalAlerts(): void {
  disabled.clear();
  clearSourceCache();
  fetchText = defaultFetch;
}

function decode(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cells(row: string): string[] {
  return [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((match) => decode(match[1] ?? ""));
}

function rowsOf(html: string): string[][] {
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((match) => cells(match[1] ?? ""));
}

function withheld(value: string): boolean {
  return /^(restricted|withheld|confidential|redacted)$/i.test(value.trim());
}

const ROUTE_DESIGNATORS = new Set([
  "IH", "I", "US", "U.S.", "U.S", "SH", "FM", "RM", "RR", "TX", "HWY", "HIGHWAY",
  "FWY", "FREEWAY", "LOOP", "LP", "SPUR", "INTERSTATE", "RTE", "ROUTE", "RT", "CR",
  "PR", "SL", "SS", "BELTWAY", "EXIT", "MM",
]);
const AMBIGUOUS_ROUTES = new Set(["RD", "ROAD", "HWY", "HIGHWAY", "FWY", "FREEWAY", "ROUTE"]);
const ROUTE_QUALIFIERS = new Set([
  "N", "S", "E", "W", "NE", "NW", "SE", "SW", "NORTH", "SOUTH", "EAST", "WEST",
  "STATE", "COUNTY", "CO", "OLD", "BUSINESS", "BUS", "ALT", "US", "TX", "TEXAS",
  "RANCH", "FARM", "PARK", "PRIVATE", "RURAL", "OF", "INTERSTATE",
]);
const ADDRESS_SEPARATORS = /(\s*[/\\@&;,()]\s*|\s+(?:at|and|near|between|btwn)\s+)/i;

function bare(token: string | undefined): string {
  return (token ?? "").toUpperCase().replace(/[.,]+$/, "");
}

function isRouteNumber(tokens: string[], index: number): boolean {
  const previous = bare(tokens[index - 1]);
  if (!previous) return false;
  if (previous === "MARKER") return bare(tokens[index - 2]) === "MILE";
  if (previous === "MARKET") return bare(tokens[index - 2]) === "TO";
  if (AMBIGUOUS_ROUTES.has(previous)) {
    if (index === 1) return true;
    const before = bare(tokens[index - 2]);
    return ROUTE_QUALIFIERS.has(before) || (before === "MARKET" && bare(tokens[index - 3]) === "TO");
  }
  return ROUTE_DESIGNATORS.has(previous);
}

/** Drop every house number. Published roads, numbered streets, exits and blocks stay as they are. */
export function coarsenAddress(value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || withheld(text)) return withheld(text) ? "Restricted" : "";
  const normalized = text.replace(/\b(\d+)\s*-\s*(\d+)(?=\s)/g, "$1-$2");
  return normalized.split(ADDRESS_SEPARATORS).map((part, partIndex) => {
    if (partIndex % 2 === 1 || !part) return part;
    const tokens = part.split(" ");
    return tokens.map((token, i) => {
      const next = tokens[i + 1] ?? "";
      if (/^\d+$/.test(token) && /^(block|blk)$/i.test(next) && i + 2 < tokens.length) {
        return String(Math.floor(Number(token) / 100) * 100);
      }
      if (isRouteNumber(tokens, i)) return token;
      const house = token.match(/^(\d+)(?:[A-Za-z]|-\d+)?$/);
      if (!house) return token;
      const nextIsName = /^[A-Za-z]/.test(next) || /^\d+(?:st|nd|rd|th)$/i.test(next);
      if (!nextIsName) return token;
      // A numbered freeway written without a prefix, such as "59 FWY".
      if (/^(fwy|freeway|hwy|highway)$/i.test(bare(next)) && !/^\d/.test(tokens[i + 2] ?? "")) return token;
      const block = Math.floor(Number(house[1]) / 100) * 100;
      return block > 0 ? block + " block of" : "block of";
    }).join(" ");
  }).join("");
}

export function milesBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function parseHoustonIncidents(html: string): { calls: DispatchCall[] } {
  const header = html.toLowerCase();
  const required = ["agency", "address", "cross street", "key map", "call time", "incident type"];
  if (required.some((label) => !header.includes(label)) || !/five minute/i.test(html)) {
    throw new Error("Houston active-incidents page format changed");
  }
  const calls: DispatchCall[] = [];
  for (const row of rowsOf(html)) {
    if (row.length < 6 || !/^(FD|PD)$/i.test(row[0] ?? "")) continue;
    const address = row[1] ?? "";
    const cross = row[2] ?? "";
    const restricted = withheld(address) || withheld(cross);
    calls.push({
      kind: `${row[0]} ${row[5] ?? ""}`.trim(),
      location: restricted ? "Restricted" : coarsenAddress(address),
      crossStreet: restricted ? "" : coarsenAddress(cross),
      time: row[4] ?? "",
      detail: row[3] ? `Key Map ${row[3]}` : "",
      locationWithheld: restricted,
    });
  }
  if (!calls.length && !/below table shows/i.test(html)) {
    throw new Error("Houston active-incidents page format changed");
  }
  return { calls };
}

export function mergeDallasCalls(rows: Array<Record<string, unknown>>): DispatchCall[] {
  const grouped = new Map<string, DispatchCall & { units: string[] }>();
  for (const row of rows) {
    const id = String(row.incident_number ?? "").trim();
    if (!id) throw new Error("Dallas active-calls format changed");
    const block = String(row.block ?? "").trim();
    const street = String(row.location ?? "").trim();
    const dallasBlock = /^\d+$/.test(block) ? String(Math.floor(Number(block) / 100) * 100) : coarsenAddress(block);
    const dallasStreet = coarsenAddress(street);
    const location = withheld(street) || withheld(block)
      ? "Restricted"
      : [dallasBlock ? `${dallasBlock} block` : "", dallasStreet].filter(Boolean).join(" of ") || "location not published";
    const unit = String(row.unit_number ?? "").trim();
    const existing = grouped.get(id);
    if (existing) {
      if (unit && !existing.units.includes(unit)) existing.units.push(unit);
      continue;
    }
    grouped.set(id, {
      kind: String(row.nature_of_call ?? "police call"),
      location,
      crossStreet: "",
      time: `${String(row.date ?? "").slice(0, 10)} ${String(row.time ?? "")}`.trim(),
      detail: [row.division, row.status, row.priority ? `priority ${row.priority}` : ""]
        .filter(Boolean)
        .join(", "),
      locationWithheld: location === "Restricted",
      units: unit ? [unit] : [],
    });
  }
  return [...grouped.entries()].map(([id, call]) => ({
    kind: call.kind,
    location: call.location,
    crossStreet: call.crossStreet,
    time: call.time,
    detail: `${id}${call.units.length ? ` units ${call.units.join(", ")}` : ""}${call.detail ? ` ${call.detail}` : ""}`,
    locationWithheld: call.locationWithheld,
  }));
}

export function parseAustinRows(body: string, label: string): DispatchCall[] {
  let rows: unknown;
  try {
    rows = JSON.parse(body);
  } catch {
    throw new Error(`${label} format changed`);
  }
  if (!Array.isArray(rows)) throw new Error(`${label} format changed`);
  const calls: DispatchCall[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (String(row.traffic_report_status ?? "") !== "ACTIVE") continue;
    const address = String(row.address ?? "");
    const restricted = withheld(address);
    const lat = Number(row.latitude);
    const lon = Number(row.longitude);
    calls.push({
      kind: `${String(row.agency ?? label).trim()} ${String(row.issue_reported ?? "")}`.trim(),
      location: restricted ? "Restricted" : coarsenAddress(address) || "location not published",
      crossStreet: "",
      time: String(row.published_date ?? ""),
      detail: label,
      locationWithheld: restricted,
      lat: restricted || !Number.isFinite(lat) ? undefined : lat,
      lon: restricted || !Number.isFinite(lon) ? undefined : lon,
    });
  }
  return calls;
}

export function parseSanAntonioFire(html: string): DispatchCall[] {
  const header = html.toLowerCase();
  if (!header.includes("problem type") || !header.includes("addrs") || !header.includes("response time")) {
    throw new Error("San Antonio fire page format changed");
  }
  const calls: DispatchCall[] = [];
  for (const row of rowsOf(html)) {
    if (row.length < 4 || /problem type/i.test(row[2] ?? "")) continue;
    if (!/\d{1,2}\/\d{1,2}\/\d{4}/.test(row[1] ?? "")) continue;
    const address = row[3] ?? "";
    const restricted = withheld(address);
    calls.push({
      kind: row[2] ?? "",
      location: restricted ? "Restricted" : coarsenAddress(address) || "location not published",
      crossStreet: restricted ? "" : coarsenAddress(row[4] ?? ""),
      time: row[1] ?? "",
      detail: row[6] ? `ZIP ${row[6]}` : "",
      locationWithheld: restricted,
    });
  }
  if (!calls.length && !/active fire/i.test(html)) throw new Error("San Antonio fire page format changed");
  return calls;
}

export function parseSanAntonioPolice(html: string): { updated: string; calls: DispatchCall[]; pages: number } {
  const header = html.toLowerCase();
  if (!header.includes("incident number") || !header.includes("problem type") || !header.includes("address")) {
    throw new Error("San Antonio police page format changed");
  }
  const updated = decode(
    html.match(/id="lblLastUpdate"[^>]*>([\s\S]*?)</i)?.[1] ??
      html.match(/Last Updated:([\s\S]*?)<span/i)?.[1] ??
      "",
  );
  const pages = Math.max(1, ...[...html.matchAll(/Page\$(\d+)/g)].map((match) => Number(match[1])));
  const calls: DispatchCall[] = [];
  for (const row of rowsOf(html)) {
    if (row.length < 5 || !/^SAPD-/i.test(row[1] ?? "")) continue;
    const address = row[4] ?? "";
    const restricted = withheld(address);
    calls.push({
      kind: row[3] ?? "",
      location: restricted ? "Restricted" : coarsenAddress(address) || "location not published",
      crossStreet: "",
      time: row[2] ?? "",
      detail: `${row[1]} ${row[5] ?? ""}`.trim(),
      locationWithheld: restricted,
    });
  }
  return { updated, calls, pages: Number.isFinite(pages) ? pages : 1 };
}

function polygonCentroid(geometry: unknown): { lat: number; lon: number } | null {
  if (!geometry || typeof geometry !== "object") return null;
  const geo = geometry as { type?: string; coordinates?: unknown };
  const ring =
    geo.type === "Polygon" && Array.isArray(geo.coordinates)
      ? geo.coordinates[0]
      : geo.type === "MultiPolygon" && Array.isArray(geo.coordinates)
        ? (geo.coordinates[0] as unknown[])?.[0]
        : null;
  if (!Array.isArray(ring) || ring.length < 3) return null;
  let lon = 0;
  let lat = 0;
  let n = 0;
  for (const point of ring) {
    if (!Array.isArray(point) || typeof point[0] !== "number" || typeof point[1] !== "number") continue;
    lon += point[0];
    lat += point[1];
    n += 1;
  }
  return n ? { lat: lat / n, lon: lon / n } : null;
}

export interface WeatherAlert {
  title: string;
  area: string;
  time: string;
  severity: string;
  lat?: number;
  lon?: number;
  approximate: boolean;
}

export function parseNwsAlerts(body: string): { updated: string; alerts: WeatherAlert[] } {
  let parsed: { type?: string; features?: unknown; updated?: string };
  try {
    parsed = JSON.parse(body) as { type?: string; features?: unknown; updated?: string };
  } catch {
    throw new Error("NWS alerts format changed");
  }
  if (parsed.type !== "FeatureCollection" || !Array.isArray(parsed.features)) {
    throw new Error("NWS alerts format changed");
  }
  const alerts: WeatherAlert[] = [];
  for (const feature of parsed.features) {
    if (!feature || typeof feature !== "object") continue;
    const row = feature as { properties?: Record<string, unknown>; geometry?: unknown };
    const props = row.properties ?? {};
    const point = polygonCentroid(row.geometry);
    alerts.push({
      title: String(props.event ?? props.headline ?? "NWS alert"),
      area: String(props.areaDesc ?? ""),
      time: String(props.sent ?? props.effective ?? parsed.updated ?? ""),
      severity: String(props.severity ?? ""),
      lat: point?.lat,
      lon: point?.lon,
      approximate: Boolean(point),
    });
  }
  return { updated: String(parsed.updated ?? ""), alerts };
}

function xmlTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? decode(match[1] ?? "") : "";
}

function sameCodes(record: Record<string, unknown>, xml: string): string[] {
  const codes: string[] = [];
  const info = Array.isArray(record.info) ? record.info : [];
  for (const block of info) {
    if (!block || typeof block !== "object") continue;
    const areas = Array.isArray((block as { area?: unknown }).area) ? (block as { area: unknown[] }).area : [];
    for (const area of areas) {
      if (!area || typeof area !== "object") continue;
      const geocode = (area as { geocode?: unknown }).geocode;
      if (!Array.isArray(geocode)) continue;
      for (const item of geocode) {
        if (item && typeof item === "object" && (item as { name?: string }).name === "SAME") {
          codes.push(String((item as { value?: unknown }).value ?? ""));
        }
      }
    }
  }
  for (const match of xml.matchAll(/<valueName>\s*SAME\s*<\/valueName>\s*<value>\s*([^<]+)\s*<\/value>/gi)) {
    codes.push(match[1]?.trim() ?? "");
  }
  return [...new Set(codes.filter(Boolean))];
}

function femaPoint(record: Record<string, unknown>): { lat: number; lon: number } | null {
  const info = Array.isArray(record.info) ? record.info : [];
  for (const block of info) {
    if (!block || typeof block !== "object") continue;
    const areas = Array.isArray((block as { area?: unknown }).area) ? (block as { area: unknown[] }).area : [];
    for (const area of areas) {
      if (!area || typeof area !== "object") continue;
      const point = polygonCentroid((area as { polygon?: unknown }).polygon);
      if (point) return point;
    }
  }
  return polygonCentroid(record.searchGeometry);
}

export interface ArchiveAlert {
  title: string;
  area: string;
  time: string;
  msgType: string;
  sender: string;
  texas: boolean;
  lat?: number;
  lon?: number;
  approximate: boolean;
}

export function parseIpawsArchive(body: string): { newest: string | null; alerts: ArchiveAlert[] } {
  let parsed: { IpawsArchivedAlerts?: unknown };
  try {
    parsed = JSON.parse(body) as { IpawsArchivedAlerts?: unknown };
  } catch {
    throw new Error("FEMA IPAWS archive format changed");
  }
  if (!Array.isArray(parsed.IpawsArchivedAlerts)) throw new Error("FEMA IPAWS archive format changed");
  const alerts: ArchiveAlert[] = [];
  let newest: string | null = null;
  for (const item of parsed.IpawsArchivedAlerts) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const xml = typeof record.originalMessage === "string" ? record.originalMessage : "";
    const info = Array.isArray(record.info) ? record.info : [];
    const first = info[0] && typeof info[0] === "object" ? (info[0] as Record<string, unknown>) : null;
    const area =
      first && Array.isArray(first.area) && first.area[0] && typeof first.area[0] === "object"
        ? String((first.area[0] as { areaDesc?: unknown }).areaDesc ?? "")
        : xmlTag(xml, "areaDesc");
    const title = String(
      first?.headline || first?.event || xmlTag(xml, "headline") || xmlTag(xml, "event") || record.msgType || "archived alert",
    );
    const sender = String(first?.senderName || xmlTag(xml, "senderName") || record.sender || "");
    const time = String(record.sent ?? "");
    if (!newest || time > newest) newest = time;
    const same = sameCodes(record, xml);
    const blob = `${area} ${sender} ${title}`.toLowerCase();
    const point = femaPoint(record);
    alerts.push({
      title,
      area,
      time,
      msgType: String(record.msgType ?? ""),
      sender,
      texas: same.some((code) => code.startsWith("048")) || /\b(tx|texas)\b/.test(blob),
      lat: point?.lat,
      lon: point?.lon,
      approximate: Boolean(point),
    });
  }
  return { newest, alerts };
}

function matchesQuery(text: string, query: string): boolean {
  return !query || text.toLowerCase().includes(query.toLowerCase());
}

function centralMs(stamp: string): number | null {
  const match = stamp.trim().match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)$/i,
  );
  if (!match) return null;
  let hour = Number(match[4]) % 12;
  if (match[7]?.toUpperCase() === "PM") hour += 12;
  const wallAsUtc = Date.UTC(
    Number(match[3]),
    Number(match[1]) - 1,
    Number(match[2]),
    hour,
    Number(match[5]),
    Number(match[6] ?? 0),
  );
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(wallAsUtc));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const shownAsUtc = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute"),
    value("second"),
  );
  return wallAsUtc - (shownAsUtc - wallAsUtc);
}

function staleFrom(stamp: string | null, limitMs: number): boolean {
  if (!stamp) return true;
  const ms = centralMs(stamp) ?? Date.parse(stamp);
  return !Number.isFinite(ms) || Date.now() - ms > limitMs;
}

async function loadRaw(
  name: string,
  url: string,
  accept: string,
  ttlMs: number,
  timeoutMs: number,
  postBody?: string,
): Promise<FetchReply & { cached: boolean }> {
  const key = `local:${name}`;
  const hit = cached<FetchReply>(key);
  if (hit) return { ...hit, cached: true };
  const response = await fetchText(url, accept, timeoutMs, postBody);
  if (!response.ok) throw new Error(`${name} HTTP ${response.status}`);
  remember(key, response, ttlMs);
  return { ...response, cached: false };
}

function disabledMessage(name: string): string | null {
  return disabled.get(name) ?? null;
}

function markDisabled(name: string, message: string): void {
  disabled.set(name, message);
}

async function loadParsed<T>(
  name: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const blocked = disabledMessage(name);
  if (blocked) throw new Error(blocked);
  const key = `parsed:${name}`;
  const hit = cached<T>(key);
  if (hit) return hit;
  try {
    const value = await loader();
    remember(key, value, ttlMs);
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : `${name} unavailable`;
    if (/format changed/.test(message)) {
      markDisabled(name, `${name} adapter disabled because the page format changed.`);
      throw new Error(disabledMessage(name) ?? message);
    }
    throw error;
  }
}

async function loadHouston(timeoutMs: number): Promise<LoadedCalls> {
  return loadParsed("houston", POLL_MS.houston, async () => {
    const raw = await loadRaw("houston", HOUSTON_URL, "text/html", POLL_MS.houston, timeoutMs);
    const parsed = parseHoustonIncidents(raw.text);
    return {
      calls: parsed.calls,
      note: "Houston HFD/HPD page updates every 5 minutes. The listing is partial and omits confidential incidents. House numbers are reduced to block level. Houston is listed as its own metro and is not clipped to the home radius.",
      dataTime: null,
      stale: false,
    };
  });
}

async function loadDallas(timeoutMs: number): Promise<LoadedCalls> {
  return loadParsed("dallas", POLL_MS.dallas, async () => {
    const raw = await loadRaw("dallas", DALLAS_URL, "application/json", POLL_MS.dallas, timeoutMs);
    let rows: unknown;
    try {
      rows = JSON.parse(raw.text);
    } catch {
      throw new Error("Dallas active-calls format changed");
    }
    if (!Array.isArray(rows)) throw new Error("Dallas active-calls format changed");
    const stale = staleFrom(raw.lastModified, STALE_MS.dallas);
    return {
      calls: mergeDallasCalls(rows as Array<Record<string, unknown>>),
      note: `Dallas police active calls refresh about every 2 minutes, and the city warns of intermittent delays. Dataset last modified: ${raw.lastModified ?? "unknown"}. ${stale ? "STALE: the refresh is older than 10 minutes." : "Refresh looks current."} Only calls with a unit on scene are listed. One row per unit is merged by incident number. No coordinates are published, so rows are not radius-filtered.`,
      dataTime: raw.lastModified,
      stale,
    };
  });
}

async function loadAustin(timeoutMs: number): Promise<LoadedCalls> {
  return loadParsed("austin", POLL_MS.austin, async () => {
    const [fire, traffic] = await Promise.all([
      loadRaw("austin-fire", AUSTIN_FIRE_URL, "application/json", POLL_MS.austin, timeoutMs),
      loadRaw("austin-traffic", AUSTIN_TRAFFIC_URL, "application/json", POLL_MS.austin, timeoutMs),
    ]);
    const newest = [fire.lastModified, traffic.lastModified].filter(Boolean).sort().at(-1) ?? null;
    const stale = staleFrom(newest, STALE_MS.austin);
    return {
      calls: [
        ...parseAustinRows(fire.text, "Austin fire"),
        ...parseAustinRows(traffic.text, "Austin traffic"),
      ],
      note: `Austin fire and traffic feeds update every 5 minutes and list ACTIVE rows only. Last modified: ${newest ?? "unknown"}. ${stale ? "STALE: the refresh is older than 15 minutes." : "Refresh looks current."} Medical calls are not published. There is no live Austin general police-call feed. Austin traffic includes some Austin PD traffic incidents, which is not general police coverage. Published points are used only for the local radius check and are not shown as exact pins.`,
      dataTime: newest,
      stale,
    };
  });
}

function hiddenFields(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const name of ["__VIEWSTATE", "__VIEWSTATEGENERATOR", "__EVENTVALIDATION"]) {
    const match = html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`));
    if (match?.[1]) fields[name] = match[1];
  }
  return fields;
}

async function loadSanAntonio(timeoutMs: number): Promise<LoadedCalls> {
  return loadParsed("san-antonio", POLL_MS.sanAntonio, async () => {
    const fire = await loadRaw("sa-fire", SA_FIRE_URL, "text/html", POLL_MS.sanAntonio, timeoutMs);
    const first = await loadRaw("sa-police", SA_POLICE_URL, "text/html", POLL_MS.sanAntonio, timeoutMs);
    const parsed = parseSanAntonioPolice(first.text);
    const calls = [...parseSanAntonioFire(fire.text), ...parsed.calls];
    const pageCount = Math.min(parsed.pages, 8);
    for (let page = 2; page <= pageCount; page += 1) {
      const fields = hiddenFields(first.text);
      const body = new URLSearchParams({
        __EVENTTARGET: "gvCalls",
        __EVENTARGUMENT: `Page$${page}`,
        ...fields,
      }).toString();
      const next = await fetchText(SA_POLICE_URL, "text/html", timeoutMs, body);
      if (!next.ok) break;
      try {
        calls.push(...parseSanAntonioPolice(next.text).calls);
      } catch {
        break;
      }
    }
    const stale = parsed.updated ? staleFrom(parsed.updated, STALE_MS.sanAntonio) : false;
    return {
      calls,
      note: `San Antonio fire uses the current public page ${SA_FIRE_URL}. The previously linked ${SA_FIRE_REQUESTED_URL} returned HTTP 500 when checked. Police calls come from ${SA_POLICE_URL}, linked from the city calls-for-service page. Addresses are hundred-block. Police page last updated: ${parsed.updated || "unknown"}. ${stale ? "STALE: the police page timestamp is older than 15 minutes." : ""} San Antonio EMS has a separate page and is not included. Google map links are not followed.`,
      dataTime: null,
      stale,
    };
  });
}

type AreaName = "home" | "houston" | "dallas" | "austin" | "sanantonio" | "coverage" | "uncovered";

export function resolveDispatchArea(raw: string): AreaName {
  const area = raw.trim().toLowerCase();
  if (!area || area === "home" || area === "near home" || area === "local") return "home";
  if (area === "coverage") return "coverage";
  if (/(houston|harris)/.test(area)) return "houston";
  if (/dallas/.test(area)) return "dallas";
  if (/(austin|travis)/.test(area)) return "austin";
  if (/(san antonio|bexar)/.test(area)) return "sanantonio";
  return "uncovered";
}

function coverageGap(area: AreaName, query: string): string | null {
  const q = query.toLowerCase();
  if (area === "austin" && /(medical|ems|ambulance)/.test(q)) {
    return "Austin medical calls are not covered. The fire feed omits medical calls. This is not a report that no medical calls are happening.";
  }
  if (area === "austin" && /(police|apd)/.test(q) && !/(traffic|crash|hazard)/.test(q)) {
    return "Austin general police calls are not covered. No live Austin police-call feed was found. Austin traffic includes some police traffic incidents only. This is not a report that no police calls are happening.";
  }
  if (area === "dallas" && /(fire|ems|medical)/.test(q)) {
    return "Dallas fire and EMS calls are not covered. The Dallas feed is police calls with a unit on scene. This is not a report that no fire calls are happening.";
  }
  if (area === "sanantonio" && /(ems|medical|ambulance)/.test(q)) {
    return "San Antonio EMS is not covered by this adapter. The fire page and the police calls page are the feeds in use. This is not a report that no EMS calls are happening.";
  }
  return null;
}

export const DISPATCH_COVERAGE = [
  "Home radius: the configured radius (20 miles by default) around the private home centre, applied locally to dispatch rows that have coordinates. Home coordinates are not sent to cloud models.",
  "Houston: HFD/HPD active incidents, block level, every 5 minutes. Listed as its own metro; rows have no coordinates, so they are not radius-filtered.",
  "Dallas: police active calls only, unit on scene, block and street, no coordinates, merged by incident number. Refresh can be delayed. Dallas fire is not covered.",
  "Austin: active fire and traffic incidents with coordinates, every 5 minutes. Medical calls are omitted. No live general police-call feed.",
  "San Antonio: active fire incidents and recent police calls, hundred-block addresses. EMS is not included. The older fire URL returned HTTP 500; the current page is activefireupdated.",
  "Any other area: not covered. An uncovered area is not the same as nothing happening.",
];

function homeConfigured(home: HomeCentre): boolean {
  return typeof home.latitude === "number" && typeof home.longitude === "number";
}

function withinHome(call: DispatchCall, home: HomeCentre): boolean {
  if (!homeConfigured(home) || call.lat == null || call.lon == null) return false;
  return milesBetween(home.latitude as number, home.longitude as number, call.lat, call.lon) <= home.radius_miles;
}

function distanceLabel(call: DispatchCall, home: HomeCentre): string {
  if (!homeConfigured(home) || call.lat == null || call.lon == null) return "";
  const miles = milesBetween(home.latitude as number, home.longitude as number, call.lat, call.lon);
  return `about ${miles.toFixed(1)} miles from the home area`;
}

function renderCalls(
  calls: DispatchCall[],
  query: string,
  home: HomeCentre,
  revealHome: boolean,
  limit: number,
): { lines: string[]; rows: Array<Record<string, unknown>> } {
  const rows = calls
    .filter((call) => matchesQuery(`${call.kind} ${call.location} ${call.crossStreet} ${call.detail}`, query))
    .slice(0, limit);
  const lines = rows.map((call) => {
    const where = call.locationWithheld
      ? "Restricted"
      : [call.location, call.crossStreet].filter(Boolean).join(" / ") || "location not published";
    const distance = distanceLabel(call, home);
    return `- ${call.time} | ${call.kind} | ${where}${call.detail ? ` | ${call.detail}` : ""}${distance ? ` | ${distance}` : ""} | unconfirmed dispatch call`;
  });
  const json = rows.map((call) => ({
    title: `${call.kind} at ${call.locationWithheld ? "Restricted" : call.location}`,
    source: "local dispatch",
    time: call.time,
    kind: "reported",
    detail: call.locationWithheld
      ? "Location withheld. Not inferred. Unconfirmed dispatch call, not a confirmed crime."
      : "Block or road level. Not a confirmed crime. Exact coordinates are not included.",
  }));
  if (revealHome && homeConfigured(home)) {
    lines.push("Home coordinates are available to this local destination only and are omitted from the call list.");
  }
  return { lines, rows: json };
}

export async function fetchLocalDispatch(
  args: Record<string, unknown>,
  timeoutMs: number,
  home: HomeCentre,
  revealHome: boolean,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const area = resolveDispatchArea(typeof args.area === "string" ? args.area : "");
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const header = [
    "Local public-safety dispatch. These are unconfirmed dispatch calls, not confirmed crimes.",
    "Restricted or withheld locations stay as published. They are not inferred, geocoded, or enriched.",
    "Display stays at block or road level. Do not look up people or link a call to a resident.",
    "This service keeps no long-term history of these locations.",
    "This is not an emergency alert service. In an emergency call 911.",
    "World news, military, outage, and weather coverage is wider than this dispatch layer.",
    revealHome
      ? "This destination may receive private home context. The call list still omits the home coordinates."
      : "Home coordinates are withheld from this destination. Distance or area labels may be included.",
  ];

  if (area === "coverage") {
    return { ok: true, dataTime: null, text: [...header, "Coverage:", ...DISPATCH_COVERAGE.map((row) => `- ${row}`)].join("\n") };
  }
  if (area === "uncovered") {
    const asked = typeof args.area === "string" ? args.area : "";
    const title = `The area "${asked}" is not covered by a local dispatch feed. Not covered is not the same as nothing happening.`;
    return {
      ok: true,
      dataTime: null,
      text: [
        ...header,
        title,
        ...DISPATCH_COVERAGE.map((row) => `- ${row}`),
        `DISPATCH_JSON ${JSON.stringify([
          {
            kind: "observed",
            title,
            source: "local dispatch coverage",
            time: new Date().toISOString(),
            detail: "No feed is configured for this area.",
          },
        ])}`,
      ].join("\n"),
    };
  }
  const gap = coverageGap(area, query);
  if (gap) return { ok: true, dataTime: null, text: [...header, gap].join("\n") };

  try {
    let loaded: LoadedCalls;
    let scopeNote = "";
    if (area === "houston") loaded = await loadHouston(timeoutMs);
    else if (area === "dallas") loaded = await loadDallas(timeoutMs);
    else if (area === "austin") loaded = await loadAustin(timeoutMs);
    else if (area === "sanantonio") loaded = await loadSanAntonio(timeoutMs);
    else {
      // Home scope: coordinate-bearing rows from the configured metro feeds that fall inside the home radius.
      const calls: DispatchCall[] = [];
      const notes: string[] = [];
      if (homeConfigured(home)) {
        const feeds: Array<[string, (t: number) => Promise<LoadedCalls>]> = [
          ["Houston", loadHouston],
          ["Dallas", loadDallas],
          ["Austin", loadAustin],
          ["San Antonio", loadSanAntonio],
        ];
        for (const [label, load] of feeds) {
          try {
            const feed = await load(timeoutMs);
            const withCoords = feed.calls.filter((call) => call.lat != null && call.lon != null);
            const inside = withCoords.filter((call) => withinHome(call, home));
            calls.push(...inside);
            if (!withCoords.length) notes.push(label + " rows have no coordinates, so they are not radius-filtered; ask for " + label + " by name.");
          } catch (error) {
            notes.push(label + " feed unavailable: " + (error instanceof Error ? error.message : "error") + ".");
          }
        }
        loaded = {
          calls,
          note: ((calls.length ? calls.length + " coordinate-bearing calls fell inside the " + home.radius_miles + "-mile home radius." : "No coordinate-bearing dispatch rows were inside the home radius.") + " " + notes.join(" ")).trim(),
          dataTime: null,
          stale: false,
        };
        scopeNote = "Home radius is " + home.radius_miles + " miles. Only dispatch rows with published coordinates can be checked against it.";
      } else {
        loaded = { calls: [], note: "", dataTime: null, stale: false };
        scopeNote = "Home centre is not configured. Set home.latitude and home.longitude in the private install config, or ask for a covered metro by name (Houston, Dallas, Austin, San Antonio).";
      }
    }
    const shown = renderCalls(loaded.calls, query, home, revealHome, 25);
    const lines = [
      ...header,
      scopeNote,
      loaded.note,
      loaded.stale ? "This feed is stale. Do not treat it as a current all-clear or a current incident list." : "",
      shown.lines.length ? shown.lines.join("\n") : "No matching rows in the current feed. An empty match is not proof that nothing is happening.",
      `DISPATCH_JSON ${JSON.stringify(shown.rows)}`,
    ].filter(Boolean);
    return { ok: true, dataTime: loaded.dataTime, text: lines.join("\n") };
  } catch (error) {
    const message = error instanceof Error ? error.message : "local dispatch unavailable";
    return { ok: false, dataTime: null, text: `${message} This is not a report that nothing is happening.` };
  }
}

export function redactHomeCoordinates(text: string, home: HomeCentre): string {
  if (!homeConfigured(home)) return text;
  const lat = String(home.latitude);
  const lon = String(home.longitude);
  return text.split(lat).join("[home latitude withheld]").split(lon).join("[home longitude withheld]");
}

export async function fetchNwsAlerts(
  args: Record<string, unknown>,
  timeoutMs: number,
  settings: AlertSettings = DEFAULT_ALERT_SETTINGS,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const blocked = disabledMessage("nws");
  if (blocked) return { ok: false, dataTime: null, text: blocked };
  const scope = args.scope === "local" ? "local" : "texas";
  if (scope === "local" && !settings.nws_local_zones.length) {
    return {
      ok: true,
      dataTime: null,
      text: "Local NWS zones are not configured. Set alerts.nws_local_zones in config.json, or omit scope for the state-wide alerts.",
    };
  }
  const url = scope === "local" ? nwsLocalUrl(settings) : nwsStateUrl(settings);
  try {
    const parsed = await loadParsed(`nws:${scope}`, POLL_MS.nws, async () => {
      const raw = await loadRaw(`nws:${scope}`, url, "application/geo+json", POLL_MS.nws, timeoutMs);
      return parseNwsAlerts(raw.text);
    });
    const lines = [
      "National Weather Service active alerts. Weather coverage is wider than the local dispatch radius.",
      "Requests send a descriptive User-Agent. Default scope is " + settings.nws_state_label + ". Pass scope=local for " + settings.nws_local_label + ".",
      "An alert polygon centroid is approximate. A missing polygon is not given an invented pin.",
      "This is not an emergency alert service. Follow official NWS instructions.",
      "NWS API documentation invites programmatic use and asks for a User-Agent. api.weather.gov/robots.txt disallows crawling; this adapter uses only the documented alerts endpoint and polls no faster than once a minute.",
      `updated: ${parsed.updated || "unknown"}.`,
      parsed.alerts.length
        ? parsed.alerts
            .slice(0, 12)
            .map(
              (alert) =>
                `- ${alert.time} | ${alert.title} | ${alert.area} | ${alert.severity}${alert.approximate ? " | polygon centroid approximate" : " | no polygon"}`,
            )
            .join("\n")
        : "No active NWS alerts for " + (scope === "local" ? settings.nws_local_label : settings.nws_state_label) + ". An empty result is not proof that no hazard exists.",
      `NWS_JSON ${JSON.stringify(
        parsed.alerts.slice(0, 8).map((alert) => ({
          title: alert.title,
          source: "NWS api.weather.gov/alerts/active",
          time: alert.time || parsed.updated,
          url,
          kind: "observed",
          lat: alert.lat,
          lon: alert.lon,
          detail: `${alert.area}. ${alert.approximate ? "Map point is an approximate polygon centroid." : "No reliable point; shown in the evidence list only."}`,
        })),
      )}`,
    ];
    return { ok: true, dataTime: parsed.updated || null, text: lines.join("\n") };
  } catch (error) {
    const message = error instanceof Error ? error.message : "NWS alerts unavailable";
    if (/format changed/.test(message)) {
      markDisabled("nws", "NWS alerts adapter disabled because the response format changed.");
      return { ok: false, dataTime: null, text: disabledMessage("nws") ?? message };
    }
    return { ok: false, dataTime: null, text: `NWS alerts unavailable: ${message}` };
  }
}

export async function fetchIpawsArchive(
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const blocked = disabledMessage("fema");
  if (blocked) return { ok: false, dataTime: null, text: blocked };
  const query = typeof args.query === "string" ? args.query.trim() : "";
  try {
    const parsed = await loadParsed("fema", POLL_MS.fema, async () => {
      const raw = await loadRaw("fema", FEMA_ARCHIVE_URL, "application/json", POLL_MS.fema, timeoutMs);
      return parseIpawsArchive(raw.text);
    });
    const rows = parsed.alerts
      .filter((alert) => alert.texas)
      .filter((alert) => matchesQuery(`${alert.title} ${alert.area} ${alert.sender}`, query))
      .slice(0, 8);
    const lines = [
      "FEMA IPAWS archived alerts. HISTORY ONLY.",
      "This dataset is published with a 24-hour delay. It is not a live alert feed and must never be presented as live.",
      "The live IPAWS feed requires a request to FEMA. This adapter does not request it.",
      "Government-alert history is wider than the local dispatch radius. Default rows are Texas archive alerts from the newest window.",
      "OpenFEMA says the archive is not an official federal report. FEMA does not validate each message.",
      "This product uses the Federal Emergency Management Agency's OpenFEMA API, but is not endorsed by FEMA. The Federal Government or FEMA cannot vouch for the data or analyses derived from these data after the data have been retrieved from the Agency's website(s).",
      "A polygon centroid is approximate. Do not reidentify people from alert text.",
      "robots: fema.gov asks for a crawl delay of 60 seconds and does not disallow the OpenFEMA API path. This adapter polls no faster than every 15 minutes.",
      `Newest archived sent time in this window: ${parsed.newest ?? "unknown"}.`,
      rows.length
        ? rows
            .map(
              (alert) =>
                `- ${alert.time} | ${alert.msgType} | ${alert.title} | ${alert.area || alert.sender} | archived, not live${alert.approximate ? " | polygon centroid approximate" : ""}`,
            )
            .join("\n")
        : "No Texas alerts in the newest archived window. That is not proof that no alert was issued.",
      `IPAWS_JSON ${JSON.stringify(
        rows.map((alert) => ({
          title: `${alert.title} (archived, not live)`,
          source: "FEMA OpenFEMA IpawsArchivedAlerts v1",
          time: alert.time,
          url: "https://www.fema.gov/openfema-data-page/ipaws-archived-alerts-v1",
          kind: "reported",
          lat: alert.lat,
          lon: alert.lon,
          detail: "History only. Published with a 24-hour delay. Not a live IPAWS alert.",
        })),
      )}`,
    ];
    return { ok: true, dataTime: parsed.newest, text: lines.join("\n") };
  } catch (error) {
    const message = error instanceof Error ? error.message : "FEMA IPAWS archive unavailable";
    if (/format changed/.test(message)) {
      markDisabled("fema", "FEMA IPAWS archive adapter disabled because the response format changed.");
      return { ok: false, dataTime: null, text: disabledMessage("fema") ?? message };
    }
    return { ok: false, dataTime: null, text: `FEMA IPAWS archive unavailable: ${message}` };
  }
}
