import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchWithTimeout } from "../http-util.ts";
import { cached, remember, SOURCE_UA } from "./cache.ts";

const ODIN_URL =
  "https://ornl.opendatasoft.com/api/explore/v2.1/catalog/datasets/odin-real-time-outages-county/records";
const MASS_URL = "https://massoutage.com/api/v1/outages?limit=20";
const STALE_MS = 36 * 60 * 60 * 1000;

interface CountyPoint {
  lat: number;
  lon: number;
}

let centroids: Record<string, [number, number]> | null = null;

function countyPoint(fips: string | undefined): CountyPoint | undefined {
  if (!fips) return undefined;
  if (!centroids) {
    const path = join(dirname(fileURLToPath(import.meta.url)), "../../data/county-centroids.json");
    centroids = JSON.parse(readFileSync(path, "utf8")) as Record<string, [number, number]>;
  }
  const hit = centroids[fips];
  return hit ? { lat: hit[0], lon: hit[1] } : undefined;
}

function matches(text: string, query: string): boolean {
  if (!query) return true;
  return text.toLowerCase().includes(query.toLowerCase());
}

export async function fetchPowerOutages(
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const state = typeof args.state === "string" ? args.state.trim() : "";
  const filter = [query, state].filter(Boolean).join(" ");
  const lines = [
    "This is not an emergency alert service. Confirm outages with the utility. In an emergency call local emergency services.",
    "Power outages are US-only in these sources. An outage is not evidence of a cyber attack.",
    "A blank county means not reported, not that the power is on.",
  ];
  const items: Array<Record<string, unknown>> = [];
  const staleOdin: Array<Record<string, unknown>> = [];
  let dataTime: string | null = null;
  let ok = false;
  let odinStale = false;

  try {
    const odinKey = `odin:${state}`;
    const cachedOdin = cached<{ newest: string | null; rows: Array<Record<string, unknown>> }>(odinKey);
    let odin = cachedOdin;
    if (!odin) {
      const where = state ? `state="${state.replace(/"/g, "")}"` : "";
      const headers = { accept: "application/json", "user-agent": SOURCE_UA };
      const newestParams = new URLSearchParams({ limit: "1", order_by: "reportedstarttime desc" });
      const rowParams = new URLSearchParams({ limit: "20", order_by: "metersaffected desc" });
      if (where) {
        newestParams.set("where", where);
        rowParams.set("where", where);
      }
      const [newestResponse, rowResponse] = await Promise.all([
        fetchWithTimeout(`${ODIN_URL}?${newestParams}`, { headers }, timeoutMs),
        fetchWithTimeout(`${ODIN_URL}?${rowParams}`, { headers }, timeoutMs),
      ]);
      const newestBody = (await newestResponse.json()) as { results?: Array<Record<string, unknown>> };
      const rowBody = (await rowResponse.json()) as { results?: Array<Record<string, unknown>> };
      if (!newestResponse.ok || !rowResponse.ok) throw new Error(`ODIN HTTP ${rowResponse.status}`);
      const rows = Array.isArray(rowBody.results) ? rowBody.results : [];
      const newest = newestBody.results?.[0]?.reportedstarttime
        ? String(newestBody.results[0].reportedstarttime)
        : null;
      odin = { newest, rows };
      remember(odinKey, odin, 15 * 60 * 1000);
    }
    ok = true;
    const newestMs = odin.newest ? Date.parse(odin.newest) : NaN;
    const stale = !Number.isFinite(newestMs) || Date.now() - newestMs > STALE_MS;
    odinStale = stale;
    lines.push(
      `ORNL/DOE ODIN county snapshot: ${odin.rows.length} rows returned. Newest reported start: ${odin.newest ?? "unknown"}. ${
        stale
          ? "This official snapshot is stale, so it is not treated as current coverage."
          : "Official participating-utility snapshot."
      }`,
    );
    if (!stale) dataTime = odin.newest;
    for (const row of odin.rows) {
      const label = `${row.county ?? ""} ${row.state ?? ""} ${row.name ?? ""}`;
      if (!matches(label, filter)) continue;
      const geo = row.geo_point_2d && typeof row.geo_point_2d === "object" ? (row.geo_point_2d as Record<string, unknown>) : null;
      const place = `${row.county ?? "county"}, ${row.state ?? ""}`.trim();
      const meters = row.metersaffected ?? null;
      const item = {
        source: "ORNL ODIN",
        kind: "observed",
        place,
        title: `${place}: ${meters ?? "?"} customers out`,
        meters,
        cause: row.cause ?? null,
        time: odin.newest ?? row.reportedstarttime ?? null,
        event_start: row.reportedstarttime ?? null,
        updated: odin.newest,
        lat: typeof geo?.lat === "number" ? geo.lat : undefined,
        lon: typeof geo?.lon === "number" ? geo.lon : undefined,
        stale,
        detail: `${stale ? "Official ODIN snapshot is stale. This row is not current coverage." : "Official participating-utility snapshot."} Event start ${row.reportedstarttime ?? "unknown"}. Last updated ${odin.newest ?? "unknown"}.`,
      };
      if (stale) staleOdin.push(item);
      else items.push(item);
    }
  } catch (error) {
    lines.push(`ORNL ODIN unavailable: ${error instanceof Error ? error.message : "error"}.`);
  }

  try {
    const cachedMass = cached<{ generated: string | null; rows: Array<Record<string, unknown>> }>("massoutage");
    let mass = cachedMass;
    if (!mass) {
      const response = await fetchWithTimeout(
        MASS_URL,
        { headers: { accept: "application/json", "user-agent": SOURCE_UA } },
        timeoutMs,
      );
      if (response.status === 429) {
        lines.push("MassOutage rate limit reached. Cached data was not available. Try again after the Retry-After wait.");
        mass = { generated: null, rows: [] };
      } else {
        const body = (await response.json()) as {
          data?: { generated_at?: string; outages?: Array<Record<string, unknown>> };
        };
        if (!response.ok) throw new Error(`MassOutage HTTP ${response.status}`);
        const rows: Array<Record<string, unknown>> = [];
        for (const outage of body.data?.outages ?? []) {
          const nested = Array.isArray(outage.nested) ? (outage.nested as Array<Record<string, unknown>>) : [];
          if (nested.length) rows.push(...nested);
          else rows.push(outage);
        }
        mass = { generated: body.data?.generated_at ?? null, rows };
        remember("massoutage", mass, 5 * 60 * 1000);
      }
    }
    if (mass.rows.length || mass.generated) ok = true;
    lines.push(
      `MassOutage unofficial aggregate, credit MassOutage (massoutage.com). Generated ${mass.generated ?? "unknown"}. Poll cache is 5 minutes. Not official utility data.`,
    );
    if (mass.generated && (!dataTime || mass.generated > dataTime)) dataTime = mass.generated;
    const matched = mass.rows.filter((row) => matches(String(row.place ?? ""), filter));
    const active = matched.filter((row) => Number(row.customers_out) > 0);
    const chosen = (active.length ? active : matched)
      .slice()
      .sort((left, right) => Number(right.customers_out ?? 0) - Number(left.customers_out ?? 0))
      .slice(0, 12);
    for (const row of chosen) {
      const place = String(row.place ?? "");
      const point = countyPoint(typeof row.fips === "string" ? row.fips : undefined);
      const meters = row.customers_out ?? null;
      items.push({
        source: "MassOutage",
        kind: "observed",
        place,
        title: `${place}: ${meters ?? "?"} customers out`,
        meters,
        time: mass.generated ?? row.opened_at ?? null,
        event_start: row.opened_at ?? null,
        updated: mass.generated,
        url: row.url ?? null,
        lat: point?.lat,
        lon: point?.lon,
        fips: row.fips ?? null,
        detail: `Unofficial MassOutage aggregate. Event start ${row.opened_at ?? "unknown"}. Last updated ${mass.generated ?? "unknown"}. County point is approximate when a county code is present.`,
      });
    }
  } catch (error) {
    lines.push(`MassOutage unavailable: ${error instanceof Error ? error.message : "error"}.`);
  }

  if (odinStale) items.push(...staleOdin);

  if (!items.length) {
    lines.push(
      filter
        ? `No power-outage rows matched ${JSON.stringify(filter)}.`
        : "No power-outage rows returned.",
    );
  }
  for (const item of items.slice(0, 8)) {
    lines.push(
      `- ${item.place}: ${item.meters ?? "?"} customers, ${item.source}, ${item.time ?? "time unknown"}${
        item.lat !== undefined ? ` @ ${item.lat},${item.lon}` : " (no reliable point)"
      }`,
    );
  }
  lines.push(`POWER_JSON ${JSON.stringify(items.slice(0, 8))}`);
  return { ok, dataTime, text: lines.join("\n") };
}
