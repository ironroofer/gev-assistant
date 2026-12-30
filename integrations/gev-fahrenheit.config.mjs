// External serve-time wrapper. The GEV checkout itself is never edited.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Set GEV_FAHRENHEIT_CHECKOUT to the absolute path of the unmodified GEV checkout.
const CHECKOUT = process.env.GEV_FAHRENHEIT_CHECKOUT;
const F = (x) => "((" + x + ") * 9 / 5 + 32)";
const once = (from, to, count = 1) => ({ from, to, count });

// Each group is all-or-nothing, so a value and its unit always agree.
export const groups = [
  {
    name: "cockpit briefing",
    files: {
      "src/ui/cockpitBriefing.js": [
        once(
          "`${Math.round(weather.temperatureC)}°C`",
          "`${Math.round(" + F("weather.temperatureC") + ")}°F`",
        ),
      ],
    },
  },
  {
    name: "local conditions",
    files: {
      "src/ui/views/panels/LocalConditions.vue": [
        once(
          "t('{n} °C', { n: formatNumber(Math.round(here.temperatureC)) })",
          "(formatNumber(Math.round(" + F("here.temperatureC") + ")) + ' °F')",
        ),
      ],
    },
  },
  {
    name: "place details",
    files: {
      "src/ui/views/panels/PlaceDetails.vue": [
        once(
          "t('{n} °C', { n: formatNumber(Math.round(here.temperatureC)) })",
          "(formatNumber(Math.round(" + F("here.temperatureC") + ")) + ' °F')",
        ),
      ],
    },
  },
  {
    name: "map weather panel",
    files: {
      "src/ui/views/panels/ViewContext.vue": [
        once(
          "t('{n} °C', { n: formatNumber(roundOf(now.temperatureC)) })",
          "(formatNumber(roundOf(" + F("now.temperatureC") + ")) + ' °F')",
        ),
        once(
          "t('feels {n}°', { n: formatNumber(roundOf(now.apparentTemperatureC)) })",
          "(function (s) { return s + (s.endsWith('°') ? 'F' : ''); })(t('feels {n}°', { n: formatNumber(roundOf(" + F("now.apparentTemperatureC") + ")) }))",
        ),
        once(
          "t('{n} °C', { n: formatNumber(Math.round(now.temperatureC)) })",
          "(formatNumber(Math.round(" + F("now.temperatureC") + ")) + ' °F')",
        ),
      ],
    },
  },
  {
    name: "weather tool text",
    files: {
      "src/tools/queries/environment.js": [
        once(
          "Number.isFinite(row.temperature_c) && `${Math.round(row.temperature_c)}°C`",
          "Number.isFinite(row.temperature_c) && `${Math.round(" + F("row.temperature_c") + ")}°F`",
        ),
      ],
    },
  },
  {
    name: "wind inspection",
    files: {
      "src/layers/wind/inspection.js": [
        once(
          "`${scalar.toFixed(1)} ${overlay === 'temperature' ? '°C' : 'hPa'}`",
          "`${(overlay === 'temperature' ? " + F("scalar") + " : scalar).toFixed(1)} ${overlay === 'temperature' ? '°F' : 'hPa'}`",
        ),
      ],
    },
  },
  {
    name: "wind presentation",
    files: {
      "src/layers/wind/presentation.js": [
        once(
          "formatQuantity(\n    reading.scalar,\n    reading.scalarKind === 'temperature' ? '°C' : 'hPa',",
          "formatQuantity(\n    reading.scalarKind === 'temperature' ? " + F("reading.scalar") + " : reading.scalar,\n    reading.scalarKind === 'temperature' ? '°F' : 'hPa',",
        ),
      ],
    },
  },
  {
    name: "temperature legend",
    files: {
      "src/layers/wind/index.js": [
        once(
          "const legendUnit = kind === 'speed' ? units : spec.units;",
          "const legendUnit = kind === 'speed' ? units : kind === 'temperature' ? '°F' : spec.units;",
        ),
        once(
          "kind === 'speed' ? value * WIND_UNITS[units] : value,",
          "kind === 'speed' ? value * WIND_UNITS[units] : kind === 'temperature' ? " + F("value") + " : value,",
        ),
      ],
      "src/ui/weatherPanel.js": [
        once(
          "zeroIndex: legend.findIndex(({ label }) => label === '0'),",
          "zeroIndex: legend.findIndex(({ label }) => label === (summary.units === '°F' ? '32' : '0')),",
        ),
      ],
      "src/ui/rail/RailCardBlocks.vue": [
        once(
          "legend.units === '°C' &&",
          "(legend.units === '°C' || legend.units === '°F') &&",
        ),
      ],
      "src/ui/styles/weather.css": [
        once("content: '0°C';", "content: '32°F';"),
      ],
    },
  },
];

const countOf = (text, part) => text.split(part).length - 1;

function applyRules(code, rules) {
  let out = code;
  for (const rule of rules) {
    if (countOf(out, rule.from) !== rule.count) return null;
    out = out.split(rule.from).join(rule.to);
  }
  return out;
}

export function fahrenheitPlugin(checkout = CHECKOUT, warn = (m) => console.warn(m)) {
  let root = checkout;
  try { root = fs.realpathSync(checkout); } catch { /* use the given path */ }
  const byFile = new Map();
  for (const group of groups) {
    for (const file of Object.keys(group.files)) byFile.set(file, group);
  }
  const warned = new Set();
  const report = (group, detail) => {
    const key = group.name + ":" + detail;
    if (warned.has(key)) return;
    warned.add(key);
    warn("[gev-fahrenheit] " + group.name + ": " + detail + "; leaving it in Celsius.");
  };

  return {
    name: "gev-fahrenheit",
    enforce: "pre",
    apply: "serve",
    buildStart() {
      for (const group of groups) {
        for (const file of Object.keys(group.files)) {
          try {
            const code = fs.readFileSync(path.join(root, file), "utf8");
            if (applyRules(code, group.files[file]) === null) report(group, "unexpected code in " + file);
          } catch {
            report(group, "could not read " + file);
          }
        }
      }
    },
    transform(code, id) {
      let file = null;
      let group = null;
      try {
        const parts = id.split("?");
        const q = new URLSearchParams(parts.slice(1).join("?"));
        // Only the main module; Vue sub-requests derive from the main module.
        for (const k of q.keys()) if (k !== "t" && k !== "direct") return null;
        let rel = null;
        for (const base of [checkout, root]) {
          const r = path.relative(base, parts[0]).split(path.sep).join("/");
          if (byFile.has(r)) { rel = r; break; }
        }
        if (!rel) return null;
        file = rel;
        group = byFile.get(rel);
        let result = null;
        for (const [other, rules] of Object.entries(group.files)) {
          const source = other === rel ? code : fs.readFileSync(path.join(root, other), "utf8");
          const changed = applyRules(source, rules);
          if (changed === null) {
            report(group, "unexpected code in " + other);
            return null;
          }
          if (other === rel) result = changed;
        }
        return result === null ? null : { code: result, map: null };
      } catch (e) {
        if (group) report(group, "conversion failed for " + file + " (" + (e instanceof Error ? e.message : String(e)) + ")");
        return null;
      }
    },
  };
}

export default async function config(env) {
  if (!CHECKOUT) throw new Error("Set GEV_FAHRENHEIT_CHECKOUT to the GEV checkout path");
  const original = (await import(pathToFileURL(path.join(CHECKOUT, "vite.config.js")).href)).default;
  const base = typeof original === "function" ? await original(env) : await original;
  return {
    ...base,
    root: base.root ?? CHECKOUT,
    envDir: base.envDir ?? CHECKOUT,
    publicDir: base.publicDir === undefined ? path.join(CHECKOUT, "public") : base.publicDir,
    plugins: [...(base.plugins ?? []), fahrenheitPlugin()],
  };
}
