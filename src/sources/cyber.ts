import { fetchWithTimeout } from "../http-util.ts";
import { cached, remember, SOURCE_UA } from "./cache.ts";

function decode(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function rssItems(xml: string): Array<{ title: string; url: string; time: string }> {
  const chunks = xml.split(/<item[\s>]/i).slice(1);
  return chunks.slice(0, 12).map((chunk) => {
    const title = decode(chunk.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "untitled");
    const url = decode(chunk.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "");
    const time = decode(chunk.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] ?? "");
    return { title, url, time };
  });
}

export async function fetchCyberAdvisories(
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const hit = cached<{ ok: boolean; dataTime: string | null; text: string }>(`cyber:${query}`);
  if (hit) return hit;

  const lines = [
    "Cyber advisories are reported official notices, not a map of attacks.",
    "Many incidents have no reliable location. Do not invent a pin.",
    "An internet or power outage is not evidence of a cyber attack. Attack-traffic origin is not attribution.",
    "This is not an emergency alert service.",
  ];
  const items: Array<Record<string, unknown>> = [];
  let ok = false;
  let dataTime: string | null = null;

  try {
    const response = await fetchWithTimeout(
      "https://www.cisa.gov/cybersecurity-advisories/all.xml",
      { headers: { accept: "application/rss+xml, application/xml, text/xml", "user-agent": SOURCE_UA } },
      timeoutMs,
    );
    const xml = await response.text();
    if (!response.ok || !xml.includes("<item")) {
      lines.push(`CISA advisory RSS unavailable from this host (HTTP ${response.status}).`);
    } else {
      ok = true;
      const advisories = rssItems(xml).filter((item) => !query || item.title.toLowerCase().includes(query));
      lines.push(`CISA advisory RSS: ${advisories.length} items${query ? ` matching ${JSON.stringify(query)}` : ""}.`);
      for (const item of advisories.slice(0, 6)) {
        items.push({
          kind: "reported",
          source: "CISA",
          title: item.title,
          url: item.url,
          time: item.time,
          detail: "Official advisory. No reliable incident location.",
        });
        if (!dataTime && item.time) dataTime = item.time;
      }
    }
  } catch {
    lines.push("CISA advisory RSS unavailable from this host.");
  }

  try {
    const response = await fetchWithTimeout(
      "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
      { headers: { accept: "application/json", "user-agent": SOURCE_UA } },
      timeoutMs,
    );
    const body = (await response.json()) as {
      dateReleased?: string;
      vulnerabilities?: Array<Record<string, unknown>>;
    };
    if (!response.ok) {
      lines.push(`CISA KEV catalog unavailable (HTTP ${response.status}).`);
    } else {
      ok = true;
      const vulns = (body.vulnerabilities ?? [])
        .filter((item) => {
          if (!query) return true;
          const hay = `${item.cveID ?? ""} ${item.vendorProject ?? ""} ${item.product ?? ""} ${item.vulnerabilityName ?? ""}`.toLowerCase();
          return hay.includes(query);
        })
        .slice(-6)
        .reverse();
      lines.push(
        `CISA Known Exploited Vulnerabilities catalog released ${body.dateReleased ?? "unknown"}. These are exploited vulnerabilities, not proof of a current attack on a place.`,
      );
      if (body.dateReleased) dataTime = body.dateReleased;
      for (const item of vulns) {
        items.push({
          kind: "reported",
          source: "CISA KEV",
          title: `${item.cveID ?? "CVE"} ${item.vulnerabilityName ?? ""}`.trim(),
          url: `https://www.cisa.gov/known-exploited-vulnerabilities-catalog`,
          time: String(item.dateAdded ?? body.dateReleased ?? ""),
          detail: "No reliable map location.",
        });
      }
      if (query && !vulns.length) lines.push(`No KEV entries matched ${JSON.stringify(query)}.`);
    }
  } catch {
    lines.push("CISA KEV catalog unavailable.");
  }

  if (!items.length) lines.push("No cyber advisory items matched.");
  for (const item of items.slice(0, 8)) {
    lines.push(`- ${item.title} — ${item.source} (${item.time || "time unknown"}) ${item.url ?? ""}`.trim());
  }
  lines.push(`CYBER_JSON ${JSON.stringify(items.slice(0, 8))}`);
  const result = { ok, dataTime, text: lines.join("\n") };
  if (ok) remember(`cyber:${query}`, result, 15 * 60 * 1000);
  return result;
}

export async function fetchCloudflareRadar(
  timeoutMs: number,
): Promise<{ ok: boolean; dataTime: string | null; text: string }> {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token) {
    return {
      ok: false,
      dataTime: null,
      text: "Cloudflare Radar is off because no CLOUDFLARE_API_TOKEN is set. No account was created.",
    };
  }
  try {
    const response = await fetchWithTimeout(
      "https://api.cloudflare.com/client/v4/radar/annotations/outages?limit=5&dateRange=7d",
      { headers: { accept: "application/json", authorization: `Bearer ${token}`, "user-agent": SOURCE_UA } },
      timeoutMs,
    );
    const body = (await response.json()) as { success?: boolean; result?: { annotations?: unknown[] } };
    if (!response.ok || !body.success) {
      return { ok: false, dataTime: null, text: `Cloudflare Radar unavailable (HTTP ${response.status}).` };
    }
    const annotations = Array.isArray(body.result?.annotations) ? body.result.annotations : [];
    return {
      ok: true,
      dataTime: new Date().toISOString(),
      text: [
        "Cloudflare Radar outage annotations. CC BY-NC 4.0. Attack origin is not attribution.",
        `RADAR_JSON ${JSON.stringify(annotations.slice(0, 5))}`,
      ].join("\n"),
    };
  } catch {
    return { ok: false, dataTime: null, text: "Cloudflare Radar unavailable." };
  }
}
