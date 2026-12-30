import assert from "node:assert/strict";
import { test } from "node:test";
import { evidenceFromTool } from "../src/display/evidence.ts";
import { locationConflicts } from "../src/display/places.ts";

test("news locations that conflict with the headline or query stay unlocated", () => {
  assert.equal(locationConflicts("And now, Cuba!", "cuba", "Manila, Philippines"), true);
  assert.equal(
    locationConflicts("Protests in Tampa and Sarasota join national opposition to US attack on Cuba", "protest", "Ukraine"),
    true,
  );
  assert.equal(locationConflicts("US Extends Flight Ban Over Cuba", "cuba", "Havana, Cuba"), false);
  assert.equal(
    locationConflicts("San Antonio Socialists Protest U.S. Military Action in Cuba", "protest", "San Antonio, United States of America"),
    false,
  );
  assert.equal(
    locationConflicts("The U.S.Attack on Cuba Sparks a Protest in Houston as Another War Looms", "protest", "Houston, United States of America"),
    false,
  );
  assert.equal(locationConflicts("Delhi protest over us strikes on Cuba left parties take to streets", "protest", "Havana, Cuba"), true);
  assert.equal(locationConflicts("Cuba: Havana Syndrome Microwave Weapon", "cuba", "White House, United States of America"), true);

  const text = [
    'Window 2 reports; 2 matched "cuba".',
    "NEWS_JSON " +
      JSON.stringify([
        {
          title: "And now, Cuba!",
          publisher: "manilatimes.net",
          publishedAt: "2026-12-29T18:30:00.000Z",
          url: "https://example.test/cuba",
          geo: { lat: 14.6042, lon: 120.982, place: "Manila, Philippines" },
        },
        {
          title: "US Extends Flight Ban Over Cuba",
          publisher: "example.test",
          publishedAt: "2026-12-29T18:45:00.000Z",
          url: "https://example.test/havana",
          geo: { lat: 23.1319, lon: -82.3642, place: "Havana, Cuba" },
        },
      ]),
  ].join("\n");
  const items = evidenceFromTool("get_news", text, "2026-12-29T19:00:00.000Z");
  assert.equal(items[0].lat, undefined);
  assert.equal(items[0].lon, undefined);
  assert.match(items[0].detail || "", /Location suppressed/);
  assert.equal(items[1].lat, 23.1319);
  assert.equal(items[1].lon, -82.3642);
});

test("military_awareness reads section rows after the prose summary", () => {
  const payload = {
    view: {},
    location: { lat: 40.64, lon: -73.78 },
    radius_km: 80,
    sections: {
      military_aircraft: {
        summary: "1 military aircraft",
        data: {
          rows: [
            {
              id: "ae21c6",
              callsign: "G26973",
              lat: 40.95498,
              lon: -73.12668,
              last_contact: "2026-12-29T18:54:10.069Z",
            },
          ],
          observed_at: "2026-12-29T18:54:10.169Z",
          source: "adsb.lol",
        },
      },
      aircraft: { summary: "0 aircraft", data: { rows: [], observed_at: "2026-12-29T18:54:10.169Z" } },
    },
  };
  const text = [
    "Military awareness within 80 km of 40.6400, -73.7800: 1 military aircraft in 80 km around 40.640, -73.780.",
    JSON.stringify(payload),
  ].join("\n");
  const items = evidenceFromTool("military_awareness", text, "2026-12-29T19:00:00.000Z");
  assert.equal(items.length, 1);
  assert.match(items[0].title, /G26973/);
  assert.equal(items[0].lat, 40.95498);
  assert.doesNotMatch(items[0].title, /No military or other aircraft/);
});

test("power evidence shows the customer count and keeps last-updated separate from event start", () => {
  const text = [
    "POWER_JSON " +
      JSON.stringify([
        {
          title: "Essex County, MA: 62620 customers out",
          place: "Essex County, MA",
          meters: 62620,
          source: "MassOutage",
          time: "2026-12-29T18:53:14.931Z",
          event_start: "2026-12-28T18:21:42.900Z",
          updated: "2026-12-29T18:53:14.931Z",
          lat: 42.6427,
          lon: -70.8649,
          detail:
            "Unofficial MassOutage aggregate. Event start 2026-12-28T18:21:42.900Z. Last updated 2026-12-29T18:53:14.931Z.",
        },
      ]),
  ].join("\n");
  const items = evidenceFromTool("get_power_outages", text, "2026-12-29T19:00:00.000Z");
  assert.match(items[0].title, /62620 customers out/);
  assert.equal(items[0].time, "2026-12-29T18:53:14.931Z");
  assert.match(items[0].detail || "", /Event start 2026-12-28T18:21:42.900Z/);
  assert.match(items[0].detail || "", /Last updated 2026-12-29T18:53:14.931Z/);
});
