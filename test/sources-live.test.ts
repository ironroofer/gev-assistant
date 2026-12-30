import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatchLocations, exactHouseNumbers } from "./address-check.ts";
import { fetchCyberAdvisories } from "../src/sources/cyber.ts";
import { fetchInternetOutages } from "../src/sources/internet.ts";
import { fetchPowerOutages } from "../src/sources/power.ts";
import { fetchGevNews } from "../src/tools/news.ts";
import {
  fetchIpawsArchive,
  fetchLocalDispatch,
  fetchNwsAlerts,
} from "../src/sources/local-alerts.ts";

const live = process.env.GEV_LIVE_TESTS === "1";
const liveSkip = live ? false : "live-network test; set GEV_LIVE_TESTS=1 to run";

test("live power, internet, cyber, and GEV news adapters return sourced rows or an honest gap", { skip: liveSkip }, async () => {
  const power = await fetchPowerOutages({ state: "Maine" }, 20000);
  assert.equal(power.ok, true);
  assert.match(power.text, /not an emergency alert service/);
  assert.match(power.text, /ORNL/);
  assert.match(power.text, /MassOutage/);
  assert.match(power.text, /POWER_JSON/);

  const internet = await fetchInternetOutages({}, 20000);
  assert.equal(internet.ok, true);
  assert.match(internet.text, /IODA/);
  assert.match(internet.text, /not evidence of a cyber attack|not proof of a cyber attack/);

  const cubaNet = await fetchInternetOutages({ country: "CU" }, 20000);
  assert.equal(cubaNet.ok, true);
  assert.match(cubaNet.text, /No IODA country events for CU|Cuba/);

  const cyber = await fetchCyberAdvisories({}, 20000);
  assert.match(cyber.text, /Do not invent a pin/);
  assert.match(cyber.text, /CISA/);
  assert.equal(cyber.text.includes("lat"), false);

  const news = await fetchGevNews("http://127.0.0.1:4173", { query: "protest", category: "protest", limit: 5 }, 20000);
  assert.equal(news.ok, true);
  assert.match(news.text, /no topic search/);
  assert.ok(news.reports.length >= 1);
  assert.ok(news.reports[0].url);
  assert.ok(news.reports[0].publisher);

  const none = await fetchGevNews("http://127.0.0.1:4173", { query: "zzzxxyy-no-such-topic", limit: 5 }, 20000);
  assert.equal(none.ok, true);
  assert.equal(none.reports.length, 0);
  assert.match(none.text, /No news reports/);
});

test("live local dispatch, NWS, and IPAWS archive stay sourced and labeled", { skip: liveSkip }, async () => {
  const home = { label: "HOME_PLACEHOLDER", latitude: null, longitude: null, radius_miles: 20 };
  const houston = await fetchLocalDispatch({ area: "Houston" }, 20000, home, false);
  assert.match(houston.text, /Houston|unavailable|format changed/);
  assert.deepEqual(dispatchLocations(houston.text).flatMap(exactHouseNumbers), [], "houston");

  const dallas = await fetchLocalDispatch({ area: "Dallas" }, 20000, home, false);
  assert.match(dallas.text, /Dallas|unavailable|format changed/);
  assert.deepEqual(dispatchLocations(dallas.text).flatMap(exactHouseNumbers), [], "dallas");

  const austin = await fetchLocalDispatch({ area: "Austin" }, 20000, home, false);
  assert.match(austin.text, /Austin|unavailable|format changed/);
  assert.deepEqual(dispatchLocations(austin.text).flatMap(exactHouseNumbers), [], "austin");
  assert.match(austin.text, /no live Austin general police-call feed|unavailable|format changed/i);

  const sanAntonio = await fetchLocalDispatch({ area: "San Antonio" }, 25000, home, false);
  assert.match(sanAntonio.text, /San Antonio|unavailable|format changed/);
  assert.deepEqual(dispatchLocations(sanAntonio.text).flatMap(exactHouseNumbers), [], "sanAntonio");

  const uncovered = await fetchLocalDispatch({ area: "El Paso" }, 5000, home, false);
  assert.match(uncovered.text, /not covered/);

  const nws = await fetchNwsAlerts({ scope: "texas" }, 20000);
  assert.match(nws.text, /National Weather Service|unavailable|format changed/);
  assert.match(nws.text, /User-Agent/);

  const archive = await fetchIpawsArchive({}, 20000);
  assert.match(archive.text, /HISTORY ONLY|unavailable|format changed/);
  assert.match(archive.text, /24-hour delay|unavailable|format changed/);
  assert.equal(/live alert feed and must never/.test(archive.text) || /unavailable|format changed/.test(archive.text), true);
});
