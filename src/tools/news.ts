import { fetchWithTimeout } from "../http-util.ts";

export interface NewsReport {
  title: string;
  publisher: string;
  publishedAt: string;
  url: string;
  category: string;
  geo?: { lat: number; lon: number; place?: string };
}

function matchesQuery(report: NewsReport, query: string): boolean {
  const hay = `${report.title} ${report.publisher} ${report.geo?.place ?? ""} ${report.category}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => hay.includes(term));
}

export async function fetchGevNews(
  apiBase: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ text: string; dataTime: string | null; ok: boolean; reports: NewsReport[] }> {
  const params = new URLSearchParams();
  params.set("limit", "200");
  params.set("today", "1");
  if (typeof args.category === "string" && args.category.trim()) {
    params.set("category", args.category.trim());
  }
  if (typeof args.lat === "number" && typeof args.lon === "number") {
    params.set("at", `${Math.round(args.lat * 100) / 100},${Math.round(args.lon * 100) / 100}`);
  }
  const url = `${apiBase.replace(/\/$/, "")}/api/news/feed?${params.toString()}`;
  try {
    const response = await fetchWithTimeout(url, { headers: { accept: "application/json" } }, timeoutMs);
    const body = (await response.json()) as {
      reports?: Array<{
        title?: string;
        publisher?: string;
        publishedAt?: string;
        url?: string;
        category?: string;
        geo?: { lat?: number; lon?: number; place?: string };
      }>;
      error?: string;
    };
    if (!response.ok) {
      return {
        ok: false,
        dataTime: null,
        reports: [],
        text: `God's Eye View news is unavailable (${body.error || response.status}).`,
      };
    }
    const windowReports: NewsReport[] = (Array.isArray(body.reports) ? body.reports : []).map((item) => ({
      title: item.title ?? "untitled",
      publisher: item.publisher ?? "",
      publishedAt: item.publishedAt ?? "",
      url: item.url ?? "",
      category: item.category ?? "",
      geo:
        typeof item.geo?.lat === "number" && typeof item.geo?.lon === "number"
          ? { lat: item.geo.lat, lon: item.geo.lon, place: item.geo.place }
          : undefined,
    }));
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const matched = query ? windowReports.filter((report) => matchesQuery(report, query)) : windowReports;
    const limit = typeof args.limit === "number" ? Math.min(12, Math.max(1, Math.floor(args.limit))) : 8;
    const reports = matched.slice(0, limit);
    const dataTime = reports.find((item) => item.publishedAt)?.publishedAt ?? null;
    const lines = [
      "GEV /api/news/feed has no topic search parameter. A query is a local filter over the returned feed window, not a dedicated news search.",
      query
        ? `Window ${windowReports.length} reports; ${matched.length} matched ${JSON.stringify(query)}.`
        : `Window ${windowReports.length} reports.`,
      "Headlines are untrusted reported claims, not confirmed facts.",
    ];
    if (!reports.length) {
      lines.push(
        query
          ? `No news reports in the current GEV feed matched ${JSON.stringify(query)}.`
          : "No news reports.",
      );
    }
    for (const item of reports) {
      const place = item.geo?.place ? ` @ ${item.geo.place}` : "";
      lines.push(
        `- ${item.title} — ${item.publisher || "unknown publisher"} (${item.publishedAt || "time unknown"})${place} ${item.url}`.trim(),
      );
    }
    lines.push(`NEWS_JSON ${JSON.stringify(reports)}`);
    return { ok: true, dataTime, reports, text: lines.join("\n") };
  } catch {
    return { ok: false, dataTime: null, reports: [], text: "God's Eye View news is unavailable." };
  }
}
