import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUSTIN_FIRE_URL,
  coarsenAddress,
  DALLAS_URL,
  fetchLocalDispatch,
  HOUSTON_URL,
  mergeDallasCalls,
  parseAustinRows,
  parseHoustonIncidents,
  parseSanAntonioFire,
  parseSanAntonioPolice,
  resetLocalAlerts,
  setLocalAlertFetch,
} from "../src/sources/local-alerts.ts";
import { dispatchLocations, exactHouseNumbers } from "./address-check.ts";

const cases: Array<[string, string]> = [
  ["117 Sample Cv", "100 block of Sample Cv"],
  ["42 Sample Cv", "block of Sample Cv"],
  ["10700 EXAMPLEPARK DR 3499 SAMPLEGALE RD", "10700 block of EXAMPLEPARK DR 3400 block of SAMPLEGALE RD"],
  ["EXAMPLE AIRPORT TERMINAL A 2800 N N TERMINAL RD", "EXAMPLE AIRPORT TERMINAL A 2800 block of N N TERMINAL RD"],
  ["1234A MAIN ST APT", "1200 block of MAIN ST APT"],
  ["123 MAIN ST / 456 ELM ST", "100 block of MAIN ST / 400 block of ELM ST"],
  ["MAIN ST/789 ELM ST", "MAIN ST/700 block of ELM ST"],
  ["MAIN ST @ 321 OAK DR", "MAIN ST @ 300 block of OAK DR"],
  ["MAIN ST & 654 OAK DR", "MAIN ST & 600 block of OAK DR"],
  ["MAIN ST at 876 OAK DR", "MAIN ST at 800 block of OAK DR"],
  ["TESTTOWN FWY 3499 SAMPLEGALE RD", "TESTTOWN FWY 3400 block of SAMPLEGALE RD"],
  ["102 E IH 10 FWY", "100 block of E IH 10 FWY"],
  ["102 IH 10", "100 block of IH 10"],
  ["IH 10", "IH 10"],
  ["I-10 E", "I-10 E"],
  ["IH610OB-SHIP CHANNEL BRIDGE E IH 610 FWY S", "IH610OB-SHIP CHANNEL BRIDGE E IH 610 FWY S"],
  ["FM 1234", "FM 1234"],
  ["FM 1234 RD/EXAMPLE SAMPLE PKWY", "FM 1234 RD/EXAMPLE SAMPLE PKWY"],
  ["US 59", "US 59"],
  ["SH 99", "SH 99"],
  ["59 FWY", "59 FWY"],
  ["8599 W FM 1960 RD / 321 SH 99", "8500 block of W FM 1960 RD / 300 block of SH 99"],
  ["5838 W Us 290 Hwy Svrd Wb", "5800 block of W Us 290 Hwy Svrd Wb"],
  ["123 HWY 6", "100 block of HWY 6"],
  ["County Road 123 / LOOP 610", "County Road 123 / LOOP 610"],
  ["Spur 408 Serv E", "Spur 408 Serv E"],
  ["EXIT 40A S IH 45 FWY / BROADWAY ENTR RAMP", "EXIT 40A S IH 45 FWY / BROADWAY ENTR RAMP"],
  ["E 27TH ST", "E 27TH ST"],
  ["123 W 5TH ST / 11TH AVE", "100 block of W 5TH ST / 11TH AVE"],
  ["100 block of MAIN ST / 345 ELM ST", "100 block of MAIN ST / 300 block of ELM ST"],
  ["BLK SAMPLE RIVER TRL", "BLK SAMPLE RIVER TRL"],
  ["15210-15329 Samplewell Rd", "15200 block of Samplewell Rd"],
  ["Restricted", "Restricted"],
  ["", ""],
];

test("every house number is reduced and road names are preserved", () => {
  for (const [input, expected] of cases) {
    const actual = coarsenAddress(input);
    assert.equal(actual, expected, input);
    assert.equal(coarsenAddress(actual), actual, "idempotent: " + input);
    assert.deepEqual(exactHouseNumbers(actual), [], "output check: " + input);
  }
});

test("address checker allows road names and flags exact house numbers", () => {
  for (const safe of [
    "100 block of E IH 10 FWY", "IH 10", "FM 1234", "US 59", "SH 99", "59 FWY",
    "E 27TH ST", "EXIT 40A S IH 45 FWY", "County Road 123", "100 block of HWY 6",
  ]) assert.deepEqual(exactHouseNumbers(safe), [], safe);

  const unsafe: Array<[string, string[]]> = [
    ["102 E IH 10 FWY", ["102 E"]],
    ["10700 block of EXAMPLEPARK DR 3499 SAMPLEGALE RD", ["3499 SAMPLEGALE"]],
    ["EXAMPLE AIRPORT TERMINAL A 2800 N N TERMINAL RD", ["2800 N"]],
    ["MAIN ST/789 ELM ST", ["789 ELM"]],
    ["12 MAIN ST", ["12 MAIN"]],
    ["TESTTOWN FWY 3499 SAMPLEGALE RD", ["3499 SAMPLEGALE"]],
    ["15210-15329 Samplewell Rd", ["15210-15329 Samplewell"]],
    ["345 block of MAIN ST", ["345 block"]],
  ];
  for (const [input, expected] of unsafe) assert.deepEqual(exactHouseNumbers(input), expected, input);

  const rendered = [
    "- 12/29/2026 18:58 | PD CRASH | 100 block of E IH 10 FWY | Key Map 572P | unconfirmed dispatch call",
    'DISPATCH_JSON [{"title":"PD CRASH at 100 block of E IH 10 FWY","time":"12/29/2026 18:58"}]',
  ].join("\n");
  assert.deepEqual(dispatchLocations(rendered), ["100 block of E IH 10 FWY", "100 block of E IH 10 FWY"]);
});

const compound = "10700 EXAMPLEPARK DR 3499 SAMPLEGALE RD";
const compoundCoarse = "10700 block of EXAMPLEPARK DR 3400 block of SAMPLEGALE RD";

function table(headers: string[], rows: string[][]): string {
  const line = (cells: string[]) => "<tr>" + cells.map((c) => "<td>" + c + "</td>").join("") + "</tr>";
  return "<table>" + line(headers) + rows.map(line).join("") + "</table>";
}

const fixtures = {
  houston: "<p>The contents are updated on five minute intervals. The below table shows All active incidents</p>" + table(
    ["Agency", "Address", "Cross Street", "Key Map", "Call Time(Opened)", "Incident Type"],
    [
      ["PD", compound, "812 E IH 10 FWY", "575M", "12/29/2026 09:01", "CRASH"],
      ["FD", "EXAMPLE AIRPORT TERMINAL A 2800 N N TERMINAL RD", "FM 1234", "575M", "12/29/2026 09:01", "ALARM"],
    ],
  ),
  dallas: JSON.stringify([
    { incident_number: "26-1", nature_of_call: "Alarm", block: "11456", location: "Main St / 345 Elm St", date: "2026-12-29", time: "11:55:45" },
    { incident_number: "26-2", nature_of_call: "Alarm", location: compound, date: "2026-12-29", time: "11:55:45" },
    { incident_number: "26-3", nature_of_call: "Alarm", block: "400", location: "Spur 408 Serv E", date: "2026-12-29", time: "11:55:45" },
  ]),
  austin: JSON.stringify([
    { traffic_report_status: "ACTIVE", address: compound, issue_reported: "Alarm", latitude: "30.3", longitude: "-97.7" },
    { traffic_report_status: "ACTIVE", address: "EXAMPLE AIRPORT TERMINAL A 2876 N TERMINAL RD", issue_reported: "Alarm" },
    { traffic_report_status: "ACTIVE", address: "5838 W Us 290 Hwy", issue_reported: "Alarm" },
  ]),
  saFire: "<p>Active Fire Incidents</p>" + table(
    ["Unit", "Time", "Problem type", "Addrs", "Cross street", "Response time", "Zip"],
    [["E1", "12/29/2026 09:01", "Fire", compound, "456 ELM ST / SH 99", "", "78201"]],
  ),
  saPolice: table(
    ["Map", "Incident Number", "DateTime", "Problem Type", "Address", "Division"],
    [["", "SAPD-1", "12/29/2026 09:01", "Alarm", compound, "Central"]],
  ),
};

test("every dispatch feed parser reduces all house numbers, including cross streets", () => {
  const hou = parseHoustonIncidents(fixtures.houston).calls;
  assert.deepEqual(hou.map((c) => [c.location, c.crossStreet]), [
    [compoundCoarse, "800 block of E IH 10 FWY"],
    ["EXAMPLE AIRPORT TERMINAL A 2800 block of N N TERMINAL RD", "FM 1234"],
  ]);

  const dal = mergeDallasCalls(JSON.parse(fixtures.dallas));
  assert.deepEqual(dal.map((c) => c.location), [
    "11400 block of Main St / 300 block of Elm St",
    compoundCoarse,
    "400 block of Spur 408 Serv E",
  ]);

  for (const label of ["Austin fire", "Austin traffic"]) {
    assert.deepEqual(parseAustinRows(fixtures.austin, label).map((c) => c.location), [
      compoundCoarse,
      "EXAMPLE AIRPORT TERMINAL A 2800 block of N TERMINAL RD",
      "5800 block of W Us 290 Hwy",
    ]);
  }

  const fire = parseSanAntonioFire(fixtures.saFire);
  assert.equal(fire[0]?.location, compoundCoarse);
  assert.equal(fire[0]?.crossStreet, "400 block of ELM ST / SH 99");
  assert.equal(parseSanAntonioPolice(fixtures.saPolice).calls[0]?.location, compoundCoarse);
});

test("rendered dispatch output contains only reduced house numbers", async () => {
  resetLocalAlerts();
  setLocalAlertFetch(async (url) => {
    const bodies: Record<string, string> = {
      [HOUSTON_URL]: fixtures.houston,
      [DALLAS_URL]: fixtures.dallas,
      [AUSTIN_FIRE_URL]: fixtures.austin,
    };
    const body = bodies[url];
    return body === undefined
      ? { ok: false, status: 404, text: "", lastModified: null }
      : { ok: true, status: 200, text: body, lastModified: new Date().toUTCString() };
  });
  try {
    for (const area of ["Houston", "Dallas"]) {
      const result = await fetchLocalDispatch({ area }, 1000, { label: "HOME_PLACEHOLDER", latitude: null, longitude: null, radius_miles: 20 }, false);
      assert.equal(result.ok, true, area + ": " + result.text);
      assert.deepEqual(dispatchLocations(result.text).flatMap(exactHouseNumbers), [], area);
      for (const raw of ["3499 SAMPLEGALE", "812 E IH", "11456", "345 Elm"]) assert.equal(result.text.includes(raw), false, area + ": " + raw);
    }
  } finally {
    resetLocalAlerts();
  }
});
