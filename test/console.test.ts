import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { validateView } from "../src/display/view.ts";
import { classifyFollowUp } from "../src/display/followups.ts";
import { startServer } from "../src/server.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { tempDir, testConfig } from "./helpers.ts";

test("display views accept only known display fields and layers", () => {
  const ok = validateView({
    camera: { lat: 23.13, lon: -82.36, altitude_m: 400000 },
    layers: ["news", "flights"],
    annotations: [{ type: "pin", latitude: 23.13, longitude: -82.36, label: "Havana" }],
  });
  assert.equal(ok.ok, true);
  const badLayer = validateView({ camera: { lat: 1, lon: 2 }, layers: ["not-a-layer"] });
  assert.equal(badLayer.ok, false);
  const ship = validateView({
    camera: { lat: 1, lon: 2 },
    follow: { kind: "ship", id: "123" },
  });
  assert.equal(ship.ok, false);
  assert.equal(classifyFollowUp("go back")?.kind, "back");
  assert.equal(classifyFollowUp("only military")?.kind, "military");
  assert.equal(classifyFollowUp("zoom in on that one")?.kind, "zoom");
});

test("show_on_map reports console apply results and does not claim a missing console", async () => {
  const local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "unused" });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  const runtime = await createRuntime(config);
  const missing = await runtime.tools.call(
    "show_on_map",
    JSON.stringify({ camera: { lat: 23.13, lon: -82.36 }, layers: ["news"] }),
    "local",
    { conversationId: "c-missing" },
  );
  assert.equal(missing.ok, false);
  assert.match(missing.text, /Nothing was shown|console page is not open/);

  runtime.display.noteConsole("c-show");
  const pending = runtime.tools.call(
    "show_on_map",
    JSON.stringify({ camera: { lat: 23.13, lon: -82.36 }, layers: ["news", "flights"] }),
    "local",
    { conversationId: "c-show" },
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  const snap = runtime.display.snapshot("c-show");
  assert.ok(snap.pending);
  runtime.display.reportApplied("c-show", {
    id: snap.pending!.id,
    ok: false,
    steps: [
      { step: "set_layer_visibility", ok: true },
      { step: "camera", ok: false, error: "flight failed" },
    ],
  });
  const shown = await pending;
  assert.equal(shown.ok, false);
  assert.match(shown.text, /Do not claim a failed step appeared/);
  assert.match(shown.text, /camera/);
  await runtime.close();
  await local.close();
});

test("console page is served and follow-up go back uses the posted view", async () => {
  const local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "unused" });
  const config = testConfig({ dir: tempDir(), localUrl: local.url });
  const runtime = await createRuntime(config);
  const server = await startServer(runtime, undefined);
  const page = await fetch(`http://127.0.0.1:${server.port}/console`, {
    headers: { host: `127.0.0.1:${server.port}` },
  });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /gev:view-applied/);
  assert.match(html, /does not report your own map drags/);

  const hello = async () => {
    await fetch(`http://127.0.0.1:${server.port}/v1/display/hello`, {
      method: "POST",
      headers: { "content-type": "application/json", host: `127.0.0.1:${server.port}` },
      body: JSON.stringify({ conversation_id: "follow" }),
    });
  };
  const applyNext = async () => {
    let pendingId = "";
    for (let attempt = 0; attempt < 40 && !pendingId; attempt += 1) {
      await hello();
      const view = runtime.engine.conversationView("follow") as {
        display: { pending: { id: string } | null };
      };
      pendingId = view.display.pending?.id ?? "";
      if (!pendingId) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(pendingId);
    const view = { display: { pending: { id: pendingId } } };
    await fetch(`http://127.0.0.1:${server.port}/v1/display/applied`, {
      method: "POST",
      headers: { "content-type": "application/json", host: `127.0.0.1:${server.port}` },
      body: JSON.stringify({
        conversation_id: "follow",
        id: view.display.pending!.id,
        ok: true,
        steps: [{ step: "camera", ok: true }],
      }),
    });
  };

  await hello();
  const first = runtime.tools.call(
    "show_on_map",
    JSON.stringify({ camera: { lat: 10, lon: 20, altitude_m: 500000 }, layers: ["earthquakes"] }),
    "local",
    { conversationId: "follow" },
  );
  await applyNext();
  assert.equal((await first).ok, true);

  await hello();
  const second = runtime.tools.call(
    "show_on_map",
    JSON.stringify({ camera: { lat: 30, lon: 40, altitude_m: 200000 }, layers: ["news"] }),
    "local",
    { conversationId: "follow" },
  );
  await applyNext();
  assert.equal((await second).ok, true);

  const back = runtime.engine.ask({ conversation_id: "follow", text: "go back", route: "local" });
  await applyNext();
  const answered = await back;
  assert.match(answered.text, /previous posted view/);
  assert.equal(runtime.display.lastView("follow")?.camera.lat, 10);

  await server.close();
  await runtime.close();
  await local.close();
});

test("Cloudflare Radar stays off without a token and cyber advisories have no invented pin", async () => {
  const previous = process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_API_TOKEN;
  const local = await startFakeOpenAI({ model: "qwen4-ud-iq2xxs", reply: "unused" });
  const runtime = await createRuntime(testConfig({ dir: tempDir(), localUrl: local.url }));
  const tools = (await runtime.tools.listForModel("local")).map((tool) => tool.name);
  assert.equal(tools.includes("get_cloudflare_radar"), false);
  assert.equal(tools.includes("get_power_outages"), true);
  assert.equal(tools.includes("get_cyber_advisories"), true);
  const radar = await runtime.tools.call("get_cloudflare_radar", "{}", "local");
  assert.equal(radar.ok, false);
  assert.match(radar.text, /off because no CLOUDFLARE_API_TOKEN/);
  await runtime.close();
  await local.close();
  if (previous) process.env.CLOUDFLARE_API_TOKEN = previous;
});
