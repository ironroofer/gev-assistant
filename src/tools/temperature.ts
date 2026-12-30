/** Convert GEV weather temperatures before model, cache, or evidence use. */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function celsiusToFahrenheit(c: number): number {
  return Number((c * 9 / 5 + 32).toFixed(1));
}

function fahrenheitKey(key: string): string | null {
  const snake = /^(?:(?:min|max|mean|average|apparent|air|sea|surface|water|feels|like|dew|dewpoint|dew_point|point|wind|chill|wet|bulb|soil|cloud|brightness)_)?(?:temperature|temp|feels_like|dew_point|dewpoint|wind_chill)(?:_(?:min|max|mean|2m|lowest|highest))?_c(?:elsius)?$/i;
  if (snake.test(key) || /^(?:temperature|temp_?min|temp_?max|min_temp|max_temp|feels_like)_c$/i.test(key)) {
    return key.replace(/_c(?:elsius)?$/i, "_f");
  }
  const camel = /^(?:(?:apparent|min|max|mean|average|air|sea|surface|water|dewPoint|dewpoint|windChill|brightness|soil|cloud|wetBulb)?[tT]emperature|feelsLike|dewPoint|dewpoint|temp)(?:[A-Z][a-z]*)?C(?:elsius)?$/;
  if (camel.test(key)) return key.replace(/C(?:elsius)?$/, "F");
  return null;
}

const TEXT_C =
  /(?<![A-Za-z0-9_.])([-−–]?\d+(?:\.\d+)?)\s*(?:°\s*C|℃|\s+degrees?\s+(?:C|Celsius|centigrade)|degC)(?![A-Za-z])/gi;

export function convertTemperatureText(text: string): string {
  return text
    .split(/(https?:\/\/[^\s"'<>]+)/gi)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(TEXT_C, (_all, number: string) => {
        const c = Number(number.replace(/[−–]/, "-"));
        return String(Math.round(c * 9 / 5 + 32)) + "°F";
      });
    })
    .join("");
}

/** Convert text Celsius, avoiding a double conversion of already converted values. */
export function toFahrenheitToolData(text: string): string {
  // Use the precise numeric reading to rewrite each weather summary, rather than
  // converting the already rounded Celsius number printed in that summary.
  const summaries = new Map<string, [string, string]>();
  const summaryCorrections: Array<{ oldText: string; newText: string }> = [];

  const segments: Array<{ text: string; json?: unknown; isJson: boolean }> = [];
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{" && text[i] !== "[") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) { end = j; break; }
      }
    }
    if (end < 0) continue;
    try {
      const parsed = JSON.parse(text.slice(i, end + 1)) as unknown;
      if (i > last) segments.push({ text: text.slice(last, i), isJson: false });
      segments.push({ text: text.slice(i, end + 1), json: parsed, isJson: true });
      last = end + 1;
      i = end;
    } catch {
      /* Not JSON; continue scanning the remaining text. */
    }
  }
  if (last < text.length) segments.push({ text: text.slice(last), isJson: false });

  const collect = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(collect); return; }
    if (!isObj(v)) return;
    const data = isObj(v.data) ? v.data : v;
    const weather = isObj(data.weather) ? data.weather : null;
    if (weather && typeof weather.temperature_c === "number" && Number.isFinite(weather.temperature_c)) {
      const printed = String(Math.round(weather.temperature_c)) + "°C";
      const precise = String(Math.round(weather.temperature_c * 9 / 5 + 32)) + "°F";
      if (typeof v.summary === "string" && v.summary.includes(printed)) {
        if (!summaries.has(v.summary)) summaries.set(v.summary, [printed, precise]);
      } else if (typeof v.summary !== "string" && weather) {
        // Standalone weather tools return the summary as the first text line.
        const first = segments.find((s) => !s.isJson)?.text ?? "";
        if (first.startsWith("Weather at ") && first.includes(printed)) {
          summaryCorrections.push({
            oldText: first.trim(),
            newText: convertTemperatureText(first.trim().replace(printed, precise + "\u0000")).replace("\u0000", ""),
          });
        }
      }
    }
    for (const child of Object.values(v)) collect(child);
  };
  for (const s of segments) if (s.isJson) collect(s.json);

  const convertString = (s: string): string => {
    let out = s;
    const protectedParts: string[] = [];
    const protect = (replacement: string) => {
      protectedParts.push(replacement);
      return "\u0001" + String(protectedParts.length - 1) + "\u0001";
    };
    for (const c of summaryCorrections) {
      if (out.includes(c.oldText)) out = out.split(c.oldText).join(protect(c.newText));
    }
    for (const [summary, [printed, precise]] of [...summaries].sort((a, b) => b[0].length - a[0].length)) {
      if (out.includes(summary)) {
        const fixed = summary.replace(printed, protect(precise));
        out = out.split(summary).join(fixed);
      }
    }
    return convertTemperatureText(out).replace(/\u0001(\d+)\u0001/g, (_m, n: string) => protectedParts[Number(n)] ?? "");
  };

  const walk = (v: unknown, key = ""): unknown => {
    if (typeof v === "string") {
      if (/^(?:url|urls|link|links|href|advisory_url)$/i.test(key) || /_url$/i.test(key)) return v;
      return convertString(v);
    }
    if (Array.isArray(v)) return v.map((item) => walk(item));
    if (!isObj(v)) return v;
    const out: Obj = {};
    for (const [k, value] of Object.entries(v)) {
      const next = fahrenheitKey(k);
      if (next && ((typeof value === "number" && Number.isFinite(value)) || value === null)) {
        if (!Object.hasOwn(v, next)) {
          out[next] = typeof value === "number" ? celsiusToFahrenheit(value) : null;
        }
      } else {
        Object.defineProperty(out, k, { value: walk(value, k), enumerable: true, writable: true, configurable: true });
      }
    }
    if (v.scalarKind === "temperature" && typeof v.scalar === "number" && Number.isFinite(v.scalar)) {
      out.scalar = celsiusToFahrenheit(v.scalar);
      out.scalar_units = "°F";
    }
    return out;
  };

  let changed = false;
  const result = segments.map((s) => {
    let next = s.text;
    if (s.isJson) {
      const converted = walk(s.json);
      if (JSON.stringify(converted) !== JSON.stringify(s.json)) next = JSON.stringify(converted);
    } else {
      next = convertString(s.text);
    }
    if (next !== s.text) changed = true;
    return next;
  }).join("");
  return changed ? result : text;
}
