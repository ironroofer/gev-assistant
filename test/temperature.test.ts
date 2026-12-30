import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { evidenceFromTool } from "../src/display/evidence.ts";
import { toFahrenheitToolData } from "../src/tools/temperature.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { FAKE_MCP_JS, tempDir, testConfig, writeFakeGevCheckout } from "./helpers.ts";

const summary = "Weather at Houston, Texas: clear sky, 17°C, wind 10 km/h.";
const weather = { observed_at: "2026-12-30T21:00:00.000Z", conditions: "clear sky", temperature_c: 16.5, feels_like_c: -5, wind_kph: 9.5 };
const location = { label: "Houston, Texas", lat: 29.76, lon: -95.37 };
const brief = "Situation in Houston: " + summary + "\n" + JSON.stringify({
  area: "Houston, Texas",
  sections: { weather: { summary, data: { location, weather, stale: false } } },
});

test("converts negative, zero and positive temperatures and leaves other units alone", () => {
  const input = JSON.stringify({
    temperatureC: 0, apparentTemperatureC: -40, weather_code: 3,
    other: { temperature_c: null, feels_like_c: 100 },
    note: "Low -10°C, high 20 °C, wind from 90°N, pressure 1012 hPa.",
    url: "https://example.com/20°C",
    unchanged: "70°F",
  });
  const out = JSON.parse(toFahrenheitToolData(input));
  assert.equal(out.temperatureF, 32);
  assert.equal(out.apparentTemperatureF, -40);
  assert.deepEqual(out.other, { temperature_f: null, feels_like_f: 212 });
  assert.equal(out.note, "Low 14°F, high 68°F, wind from 90°N, pressure 1012 hPa.");
  assert.equal(out.url, "https://example.com/20°C");
  assert.equal(out.unchanged, "70°F");
  assert.equal(toFahrenheitToolData(toFahrenheitToolData(brief)), toFahrenheitToolData(brief));
  assert.equal(toFahrenheitToolData("2 earthquakes"), "2 earthquakes");
  const single = "Weather at Houston: clear sky, 17°C.\n" + JSON.stringify({ location, weather });
  assert.match(toFahrenheitToolData(single), /^Weather at Houston: clear sky, 62°F\./);
});

test("weather question sends only Fahrenheit to the model and evidence panel", async () => {
  const dir = tempDir();
  const script = FAKE_MCP_JS
    .replace('{ name: "show_in_gods_eye_view"', '{ name: "situation_brief", description: "Brief", inputSchema: { type: "object" } }, { name: "show_in_gods_eye_view"')
    .replace('const text = name ===', 'const text = name === "situation_brief" ? ' + JSON.stringify(brief) + ' : name ===');
  const checkout = writeFakeGevCheckout(dir, script);
  let calls = 0;
  const fake = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: () => {
      calls++;
      if (calls === 1) return JSON.stringify({ needs_live_data: true, place: "Houston", tools: ["get_nws_alerts", "get_news"], layers: [] });
      return "Houston is 62°F and clear.";
    },
  });
  const config = testConfig({ dir, localUrl: fake.url, checkout });
  config.tools.local_planner = true;
  config.tools.allowlist = ["situation_brief", "get_news"];
  const runtime = await createRuntime(config);
  try {
    const answer = await runtime.engine.ask({ conversation_id: "weather", text: "What is the temperature in Houston?" });
    assert.ok(answer.metadata.tools_used.includes("situation_brief"));
    const sent = JSON.stringify(fake.requests.at(-1));
    assert.match(sent, /62°F/);
    assert.match(sent, /temperature_f\\+":61.7/);
    assert.match(sent, /feels_like_f\\+":23/);
    assert.match(sent, /Fahrenheit/);
    assert.doesNotMatch(sent, /°C|temperature_c|feels_like_c/);
    const evidence = runtime.display.snapshot("weather").evidence;
    assert.equal(evidence.length, 2); // weather plus the additional news lookup
    assert.match(evidence[0].title, /62°F/);
    assert.match(evidence[0].detail ?? "", /23°F/);
    const cached = await runtime.tools.call("situation_brief", JSON.stringify({ area: { place: "Houston" } }));
    assert.doesNotMatch(cached.text, /°C|temperature_c/);
    assert.deepEqual(
      evidenceFromTool("situation_brief", brief, "2026-12-30T21:00:00Z").map((e) => e.title),
      [evidence[0].title],
    );
  } finally {
    await runtime.close();
    await fake.close();
  }
});

test("serve-time GEV transform converts displays and fails safe when upstream changes", async () => {
  const href = pathToFileURL(join(process.cwd(), "integrations/gev-fahrenheit.config.mjs")).href;
  const mod = await import(href);
  const dir = tempDir();
  const originals: Record<string, string> = {};
  for (const g of mod.groups) {
    for (const [file, rules] of Object.entries(g.files) as Array<[string, Array<{ from: string }>]>) {
      originals[file] = rules.map((r) => r.from).join("\n");
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), originals[file]);
    }
  }
  const warnings: string[] = [];
  const plugin = mod.fahrenheitPlugin(dir, (m: string) => warnings.push(m));
  plugin.buildStart();
  assert.deepEqual(warnings, []);
  for (const [file, code] of Object.entries(originals)) {
    assert.ok(plugin.transform(code, join(dir, file)), file);
    assert.equal(readFileSync(join(dir, file), "utf8"), code);
  }
  assert.equal(plugin.transform("units: '°C'", join(dir, "src/layers/wind/fields.js")), null);

  const cockpit = "src/ui/cockpitBriefing.js";
  const changed = "temperature: weather.temperatureC + ' °C'";
  assert.equal(plugin.transform(changed, join(dir, cockpit)), null);
  assert.match(warnings.join("\n"), /leaving it in Celsius/);

  // If one legend file changes, every legend file stays in Celsius.
  const legend = mod.groups.find((g: { name: string }) => g.name === "temperature legend");
  writeFileSync(join(dir, "src/ui/styles/weather.css"), "content: 'freezing';");
  for (const file of Object.keys(legend.files)) {
    const code = readFileSync(join(dir, file), "utf8");
    assert.equal(plugin.transform(code, join(dir, file)), null);
  }
  assert.ok(plugin.transform(originals[cockpit], join(dir, cockpit)));
});
