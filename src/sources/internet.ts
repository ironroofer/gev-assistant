import { fetchWithTimeout } from "../http-util.ts";
import { cached, remember, SOURCE_UA } from "./cache.ts";

const COUNTRY_POINTS: Record<string, { name: string; lat: number; lon: number }> = {
  CU: { name: "Cuba", lat: 21.5, lon: -79.5 },
  PR: { name: "Puerto Rico", lat: 18.2, lon: -66.5 },
  US: { name: "United States", lat: 39.8, lon: -98.6 },
  GE: { name: "Georgia", lat: 42.3, lon: 43.4 },
  NG: { name: "Nigeria", lat: 9.1, lon: 8.7 },
  UA: { name: "Ukraine", lat: 48.4, lon: 31.2 },
  IR: { name: "Iran", lat: 32.4, lon: 53.7 },
  SD: { name: "Sudan", lat: 15.5, lon: 30.2 },
  MM: { name: "Myanmar", lat: 21.9, lon: 96.0 },
};

export async function fetchInternetOutages(
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const country = typeof args.country === "string" ? args.country.trim().toUpperCase() : "";
  const until = Math.floor(Date.now() / 1000);
  const from = until - 24 * 60 * 60;
  const cacheKey = `ioda:${country || "all"}`;
  const hit = cached<{ text: string; dataTime: string | null; ok: boolean }>(cacheKey);
  if (hit) return hit;

  const params = new URLSearchParams({
    from: String(from),
    until: String(until),
    entityType: "country",
    limit: "8",
    extendWindow: "0",
  });
  if (country) params.set("entityCode", country);
  const url = `https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events?${params}`;
  try {
    const response = await fetchWithTimeout(
      url,
      { headers: { accept: "application/json", "user-agent": SOURCE_UA } },
      timeoutMs,
    );
    const body = (await response.json()) as {
      error?: unknown;
      copyright?: string;
      data?: Array<Record<string, unknown>>;
    };
    if (!response.ok || body.error) {
      return {
        ok: false,
        dataTime: null,
        text: `IODA internet outage data is unavailable (${String(body.error ?? response.status)}).`,
      };
    }
    const rows = (Array.isArray(body.data) ? body.data : []).filter((row) => {
      const start = typeof row.start === "number" ? row.start : NaN;
      return Number.isFinite(start) && start >= from && start <= until;
    });
    const items = rows.slice(0, 8).map((row) => {
      const location = String(row.location ?? "");
      const code = location.startsWith("country/") ? location.slice("country/".length) : "";
      const point = COUNTRY_POINTS[code];
      const start = typeof row.start === "number" ? new Date(row.start * 1000).toISOString() : null;
      return {
        kind: "observed",
        source: "IODA Georgia Tech",
        place: String(row.location_name ?? point?.name ?? location),
        code,
        datasource: row.datasource ?? null,
        score: row.score ?? null,
        time: start,
        lat: point?.lat,
        lon: point?.lon,
        detail:
          "Country-level connectivity detection, not a street location and not proof of a cyber attack. IODA signals are estimates. Raw alerts can be retracted; this result uses outage events.",
      };
    });
    const lines = [
      "IODA internet connectivity events from the last 24 hours. No API key.",
      body.copyright ?? "Copyright Georgia Tech Research Corporation. All rights reserved. No open license is published.",
      "An internet disruption is not evidence of a cyber attack. An empty result is not proof the network is healthy.",
      "Cloudflare Radar stays off unless CLOUDFLARE_API_TOKEN is set. No account was created.",
    ];
    if (!items.length) {
      lines.push(country ? `No IODA country events for ${country} in the last 24 hours.` : "No IODA country events in the last 24 hours.");
    }
    for (const item of items) {
      lines.push(`- ${item.place}: ${item.datasource ?? "source unknown"} score ${item.score ?? "?"} at ${item.time ?? "time unknown"}`);
    }
    lines.push(`INTERNET_JSON ${JSON.stringify(items)}`);
    const result = {
      ok: true,
      dataTime: items.find((item) => item.time)?.time ?? new Date().toISOString(),
      text: lines.join("\n"),
    };
    remember(cacheKey, result, 5 * 60 * 1000);
    return result;
  } catch {
    return { ok: false, dataTime: null, text: "IODA internet outage data is unavailable." };
  }
}
