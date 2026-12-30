import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createRuntime } from "../src/app.ts";
import {
  coarsenAddress,
  fetchLocalDispatch,
  mergeDallasCalls,
  parseAustinRows,
  parseHoustonIncidents,
  resetLocalAlerts,
  setLocalAlertFetch,
} from "../src/sources/local-alerts.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { tempDir, testConfig } from "./helpers.ts";

const houstonHtml = `<html><body>The contents are updated on five minute intervals. The below table shows All active incidents<table><tr><th>Agency</th><th>Address</th><th>Cross Street</th><th>Key Map</th><th>Call Time(Opened)</th><th>Incident Type</th><th>Combined Response</th></tr><tr><td>PD</td><td>9465 EXAMPLEWOOD ST</td><td>BLK SAMPLE RIVER TRL</td><td>575M</td><td>12/29/2026 09:01</td><td>CRASH/MAJOR/NON FATAL</td><td>N</td></tr></table></body></html>`;

const home = { label: "HOME_PLACEHOLDER", latitude: 12.3456, longitude: -98.7654, radius_miles: 20 };

test("dispatch parsers keep restricted locations and coarsen house numbers", () => {
  const houston = parseHoustonIncidents(houstonHtml);
  assert.equal(houston.calls[0]?.location, "9400 block of EXAMPLEWOOD ST");
  assert.equal(houston.calls[0]?.location.includes("9465"), false);
  assert.equal(coarsenAddress("117 Sample Cv"), "100 block of Sample Cv");
});

test("Dallas rows merge by incident number and Austin archived rows stay out", () => {
  const merged = mergeDallasCalls([
    { incident_number: "26-1", nature_of_call: "Burglary", block: "11400", location: "Testbird Ln", unit_number: "B202", status: "At Scene", date: "2026-12-29", time: "11:55:45" },
    { incident_number: "26-1", nature_of_call: "Burglary", block: "11400", location: "Testbird Ln", unit_number: "B203", status: "At Scene", date: "2026-12-29", time: "11:55:45" },
  ]);
  assert.equal(merged.length, 1);
  assert.match(merged[0]?.detail ?? "", /B202, B203/);
  assert.equal(merged[0]?.location, "11400 block of Testbird Ln");
  const austin = parseAustinRows(
    JSON.stringify([
      { traffic_report_status: "ARCHIVED", address: "806 E Samplecrest Ln", issue_reported: "Grass Fire", latitude: "30.3", longitude: "-97.7" },
      { traffic_report_status: "ACTIVE", address: "117 Sample Cv", issue_reported: "Alarm", latitude: "12.35", longitude: "-98.76", agency: "FIRE" },
    ]),
    "Austin fire",
  );
  assert.equal(austin.length, 1);
  assert.equal(austin[0]?.location, "100 block of Sample Cv");
});

test("home radius uses the private centre and cloud text omits those coordinates", async () => {
  resetLocalAlerts();
  setLocalAlertFetch(async (url) => {
    if (url.includes("wpu4-x69d") || url.includes("dx9v-zd7x")) {
      const near = url.includes("wpu4-x69d");
      return {
        ok: true,
        status: 200,
        lastModified: new Date().toUTCString(),
        text: JSON.stringify([
          {
            traffic_report_status: "ACTIVE",
            address: near ? "100 Placeholder Rd" : "900 Far Rd",
            issue_reported: "Alarm",
            latitude: near ? "12.35" : "30.27",
            longitude: near ? "-98.76" : "-97.74",
            agency: "FIRE",
            published_date: "2026-12-29T17:00:00.000Z",
          },
        ]),
      };
    }
    return { ok: false, status: 404, text: "missing", lastModified: null };
  });
  const local = await fetchLocalDispatch({ area: "home" }, 1000, home, true);
  assert.equal(local.ok, true);
  assert.match(local.text, /Restricted/);
  assert.match(local.text, /100 block of Placeholder Rd/);
  assert.equal(local.text.includes("900 block of Far Rd"), false);
  assert.equal(local.text.includes("12.3456"), false);
  assert.equal(local.text.includes("-98.7654"), false);
  assert.match(local.text, /miles from the home area/);

  const cloud = await fetchLocalDispatch({ area: "austin" }, 1000, home, false);
  assert.equal(cloud.text.includes("12.3456"), false);
  assert.match(cloud.text, /Home coordinates are withheld/);
  resetLocalAlerts();
});

test("uncovered areas and unpublished call types are not reported as quiet", async () => {
  resetLocalAlerts();
  const uncovered = await fetchLocalDispatch({ area: "El Paso" }, 1000, home, false);
  assert.match(uncovered.text, /not covered/);
  assert.match(uncovered.text, /not the same as nothing happening/);
  const austinPolice = await fetchLocalDispatch({ area: "Austin", query: "police calls" }, 1000, home, false);
  assert.match(austinPolice.text, /No live Austin police-call feed/);
  const austinMedical = await fetchLocalDispatch({ area: "Austin", query: "medical" }, 1000, home, false);
  assert.match(austinMedical.text, /Medical calls are not covered|medical calls are not covered/i);
  const dallasFire = await fetchLocalDispatch({ area: "Dallas", query: "fire" }, 1000, home, false);
  assert.match(dallasFire.text, /Dallas fire and EMS calls are not covered/);
});

test("a changed page format disables that adapter", async () => {
  resetLocalAlerts();
  let calls = 0;
  setLocalAlertFetch(async () => {
    calls += 1;
    return { ok: true, status: 200, text: "<html>unexpected layout</html>", lastModified: null };
  });
  const first = await fetchLocalDispatch({ area: "Houston" }, 1000, home, false);
  assert.equal(first.ok, false);
  assert.match(first.text, /format changed/);
  const second = await fetchLocalDispatch({ area: "Houston" }, 1000, home, false);
  assert.equal(second.ok, false);
  assert.equal(calls, 1);
  resetLocalAlerts();
});

test("cloud tool results do not include the configured home coordinates", async () => {
  resetLocalAlerts();
  setLocalAlertFetch(async (url) => {
    return { ok: true, status: 200, text: "[]", lastModified: new Date().toUTCString() };
  });
  const localModel = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "unused" });
  const config = testConfig({ dir: tempDir(), localUrl: localModel.url });
  config.home = home;
  const runtime = await createRuntime(config);
  const cloud = await runtime.tools.call("get_local_dispatch", JSON.stringify({ area: "home" }), "grok");
  assert.equal(cloud.text.includes("12.3456"), false);
  assert.equal(cloud.text.includes("-98.7654"), false);
  assert.match(cloud.text, /Home coordinates are withheld/);
  await runtime.close();
  await localModel.close();
  resetLocalAlerts();
});

test("source adapters do not call Broadcastify, OpenMHz, or CrimeRadar", () => {
  const source = readFileSync(new URL("../src/sources/local-alerts.ts", import.meta.url), "utf8");
  assert.equal(/broadcastify|openmhz|crimeradar/i.test(source), false);
  assert.equal(source.includes("ipaws-open"), false);
});
