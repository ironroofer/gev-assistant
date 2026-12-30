import type { EvidenceItem } from "./hub.ts";
import { toFahrenheitToolData } from "../tools/temperature.ts";
import { locationConflicts } from "./places.ts";

type Draft = Omit<EvidenceItem, "n">;

function jsonTail(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function sectionRows(section: unknown): Array<Record<string, unknown>> {
  if (!section || typeof section !== "object") return [];
  const data = (section as Record<string, unknown>).data;
  if (Array.isArray(data)) return asRows(data);
  if (data && typeof data === "object") return asRows((data as Record<string, unknown>).rows);
  return [];
}

function sectionObservedAt(section: unknown): string | null {
  if (!section || typeof section !== "object") return null;
  const data = (section as Record<string, unknown>).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const observed = (data as Record<string, unknown>).observed_at;
  return typeof observed === "string" ? observed : null;
}

function aircraftEvidence(
  row: Record<string, unknown>,
  source: string,
  observedAt: string,
  label: string,
): Draft {
  return {
    kind: "observed",
    title: `${String(row.callsign ?? row.id ?? label)} near the queried area`,
    source,
    time: String(row.last_contact ?? observedAt),
    lat: typeof row.lat === "number" ? row.lat : undefined,
    lon: typeof row.lon === "number" ? row.lon : undefined,
    aircraft_id: typeof row.id === "string" ? row.id : undefined,
    detail:
      "Current aircraft near a place are not evidence of involvement in an event. Live flight data may not cover a past event.",
  };
}

function asRows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    : [];
}

export function evidenceFromTool(name: string, text: string, fetchedAt: string, query = ""): Draft[] {
  const start = text.indexOf("<<<");
  const end = text.lastIndexOf(">>>");
  if (start >= 0 && end > start) text = text.slice(start + 3, end).trim();
  text = toFahrenheitToolData(text);
  const items: Draft[] = [];
  if (name === "situation_brief" || name === "get_weather" || name === "get_regional_brief") {
    const payload = jsonTail(text);
    const sections = payload?.sections && typeof payload.sections === "object"
      ? (payload.sections as Record<string, unknown>)
      : null;
    const section = sections?.weather && typeof sections.weather === "object"
      ? (sections.weather as Record<string, unknown>)
      : null;
    const data = section?.data && typeof section.data === "object"
      ? (section.data as Record<string, unknown>)
      : payload;
    const weather = data?.weather && typeof data.weather === "object"
      ? (data.weather as Record<string, unknown>)
      : null;
    if (weather && typeof weather.temperature_f === "number") {
      const location = data?.location && typeof data.location === "object"
        ? (data.location as Record<string, unknown>)
        : null;
      const place = typeof location?.label === "string"
        ? location.label
        : typeof payload?.area === "string" ? payload.area : "the requested area";
      const parts = [
        String(Math.round(weather.temperature_f)) + "°F",
        typeof weather.conditions === "string" ? weather.conditions : "",
      ].filter(Boolean);
      const details: string[] = [];
      if (typeof weather.feels_like_f === "number") details.push("Feels like " + String(Math.round(weather.feels_like_f)) + "°F.");
      if (typeof weather.wind_kph === "number") details.push("Wind " + String(Math.round(weather.wind_kph)) + " km/h.");
      if (data?.stale === true) details.push("Weather data may be stale.");
      items.push({
        kind: "observed",
        title: "Weather at " + place + ": " + parts.join(", "),
        source: "GEV " + name,
        time: typeof weather.observed_at === "string" ? weather.observed_at : fetchedAt,
        ...(typeof location?.lat === "number" && typeof location?.lon === "number"
          ? { lat: location.lat, lon: location.lon }
          : {}),
        ...(details.length ? { detail: details.join(" ") } : {}),
      });
    }
    if (name !== "situation_brief") return items;
  }
  if (name === "get_news") {
    const marker = "NEWS_JSON ";
    const at = text.lastIndexOf(marker);
    const queryMatch = text.match(/matched "([^"]*)"/);
    const newsQuery = queryMatch?.[1] || query;
    if (at >= 0) {
      try {
        const reports = JSON.parse(text.slice(at + marker.length)) as Array<Record<string, unknown>>;
        for (const report of reports.slice(0, 8)) {
          const geo = report.geo && typeof report.geo === "object" ? (report.geo as Record<string, unknown>) : null;
          const title = String(report.title ?? "untitled headline");
          const place = typeof geo?.place === "string" ? geo.place : undefined;
          const conflict = locationConflicts(title, newsQuery, place);
          const located = !conflict && typeof geo?.lat === "number" && typeof geo?.lon === "number";
          items.push({
            kind: "reported",
            title,
            source: String(report.publisher ?? "GEV news feed"),
            time: String(report.publishedAt ?? fetchedAt),
            url: typeof report.url === "string" ? report.url : undefined,
            lat: located ? (geo!.lat as number) : undefined,
            lon: located ? (geo!.lon as number) : undefined,
            detail: conflict
              ? `${place ? place + ". " : ""}Location suppressed because the machine-coded place conflicts with the headline or query. Reported, not confirmed.`
              : `${place ? place + ". " : ""}GDELT place is machine-coded and may be wrong. Reported, not confirmed.`,
          });
        }
      } catch {
        /* headlines stay in the tool text */
      }
    }
    if (!items.length) {
      items.push({
        kind: "reported",
        title: "No matching headlines in the current GEV news window",
        source: "GEV /api/news/feed",
        time: fetchedAt,
        detail: "The feed has no topic search. An empty match is not proof that nothing happened.",
      });
    }
    return items;
  }

  const payload = jsonTail(text);
  if (name === "get_earthquakes") {
    const rows = asRows(payload?.rows).slice(0, 5);
    for (const row of rows) {
      items.push({
        kind: "observed",
        title: `M${String(row.magnitude ?? "?")} ${String(row.place ?? "earthquake")}`,
        source: "GEV get_earthquakes",
        time: String(row.time ?? fetchedAt),
        lat: typeof row.lat === "number" ? row.lat : undefined,
        lon: typeof row.lon === "number" ? row.lon : undefined,
      });
    }
    return items;
  }
  if (name === "get_cyclones") {
    const storms = asRows(payload?.storms);
    if (!storms.length) {
      items.push({
        kind: "observed",
        title: "No active tropical cyclones in the current GEV list",
        source: String(payload?.source ?? "GEV get_cyclones"),
        time: fetchedAt,
        detail: "An empty cyclone list is not proof that no storm exists outside this feed.",
      });
      return items;
    }
    for (const storm of storms.slice(0, 5)) {
      items.push({
        kind: "observed",
        title: String(storm.name ?? storm.id ?? "cyclone"),
        source: String(payload?.source ?? "GEV get_cyclones"),
        time: String(storm.time ?? storm.updated ?? fetchedAt),
        lat: typeof storm.lat === "number" ? storm.lat : undefined,
        lon: typeof storm.lon === "number" ? storm.lon : undefined,
      });
    }
    return items;
  }
  if (name === "military_awareness") {
    const sections = payload?.sections && typeof payload.sections === "object" ? (payload.sections as Record<string, unknown>) : {};
    const military = sectionRows(sections.military_aircraft);
    const aircraft = sectionRows(sections.aircraft);
    const observedAt = String(
      sectionObservedAt(sections.military_aircraft) ?? sectionObservedAt(sections.aircraft) ?? fetchedAt,
    );
    if (!military.length && !aircraft.length) {
      items.push({
        kind: "observed",
        title: "No military or other aircraft returned for this lookup",
        source: "GEV military_awareness",
        time: observedAt,
        detail:
          "An empty result is not proof of no activity. Military aircraft may not broadcast, and live flight data may not cover the time of a past event.",
      });
      return items;
    }
    for (const row of military.slice(0, 5)) {
      items.push(aircraftEvidence(row, "GEV military_awareness", observedAt, "military aircraft"));
    }
    for (const row of aircraft.slice(0, 3)) {
      items.push(aircraftEvidence(row, "GEV military_awareness", observedAt, "aircraft"));
    }
    return items;
  }
  if (name === "aircraft_in_area" || name === "find_aircraft") {
    const rows = asRows(payload?.rows);
    const observedAt = String(payload?.observed_at ?? fetchedAt);
    if (!rows.length) {
      items.push({
        kind: "observed",
        title: "No aircraft returned for this lookup",
        source: String(payload?.source ?? `GEV ${name}`),
        time: observedAt,
        detail:
          "An empty result is not proof of no activity. Military aircraft may not broadcast, and live flight data may not cover the time of a past event.",
      });
      return items;
    }
    for (const row of rows.slice(0, 5)) {
      items.push(aircraftEvidence(row, String(payload?.source ?? `GEV ${name}`), observedAt, "aircraft"));
    }
    return items;
  }
  if (
    name === "get_power_outages" ||
    name === "get_internet_outages" ||
    name === "get_cyber_advisories" ||
    name === "get_local_dispatch" ||
    name === "get_nws_alerts" ||
    name === "get_ipaws_archive"
  ) {
    const marker =
      name === "get_power_outages"
        ? "POWER_JSON "
        : name === "get_internet_outages"
          ? "INTERNET_JSON "
          : name === "get_cyber_advisories"
            ? "CYBER_JSON "
            : name === "get_local_dispatch"
              ? "DISPATCH_JSON "
              : name === "get_nws_alerts"
                ? "NWS_JSON "
                : "IPAWS_JSON ";
    const at = text.lastIndexOf(marker);
    if (at >= 0) {
      try {
        const rows = JSON.parse(text.slice(at + marker.length)) as Array<Record<string, unknown>>;
        for (const row of rows.slice(0, 8)) {
          items.push({
            kind: row.kind === "reported" ? "reported" : "observed",
            title: String(row.title ?? row.place ?? "item"),
            source: String(row.source ?? name),
            time: String(
              name === "get_power_outages" ? (row.updated ?? row.time ?? fetchedAt) : (row.time ?? fetchedAt),
            ),
            url: typeof row.url === "string" ? row.url : undefined,
            lat: typeof row.lat === "number" ? row.lat : undefined,
            lon: typeof row.lon === "number" ? row.lon : undefined,
            detail: typeof row.detail === "string" ? row.detail : undefined,
          });
        }
      } catch {
        /* tool text still carries the rows */
      }
    }
    if (!items.length) {
      items.push({
        kind: name === "get_cyber_advisories" ? "reported" : "observed",
        title: "No matching rows from this source",
        source: name,
        time: fetchedAt,
        detail: "An empty result is not proof that nothing happened.",
      });
    }
    return items;
  }
  return items;
}
