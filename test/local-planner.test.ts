import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntime } from "../src/app.ts";
import { deduplicateAnswer, guardUncheckedLiveAnswer } from "../src/local-planner.ts";
import { startFakeOpenAI } from "./fakes/openai.ts";
import { FAKE_MCP_JS, tempDir, testConfig, writeFakeGevCheckout } from "./helpers.ts";

test("deduplicateAnswer removes doubled Qwen output and glued preambles", () => {
  const block =
    "Cuba military update: GEV news returned 0 matching headlines as of 1:30 PM CST. Military awareness showed 2 nearby aircraft.";
  const doubled = `I'll check the latest news and military awareness for Cuba.${block}\n\n${block}`;
  assert.equal(deduplicateAnswer(doubled), block);
});

test("guardUncheckedLiveAnswer blocks fabricated live-check claims when no data tool succeeded", () => {
  const fabricated =
    "I checked the live GEV news feed and power outage tool. The outage tool returned a large feed (326,915+ rows) with no power outages reported.";
  const guarded = guardUncheckedLiveAnswer(fabricated, {
    liveQuestion: true,
    successfulDataTools: 0,
    failedTools: ["get_power_outages"],
    gevAvailable: true,
  });
  assert.doesNotMatch(guarded, /326,915|I checked the live/i);
  assert.match(guarded, /could not check live sources/i);
  assert.match(guarded, /get_power_outages/);
});

test("local planner runs live tools and moves the map even when model never emits tool_calls", async () => {
  const dir = tempDir();
  const checkout = writeFakeGevCheckout(dir, FAKE_MCP_JS);
  let callIndex = 0;
  const fake = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: (body) => {
      callIndex += 1;
      // Imitate Qwen failing to emit native tool_calls:
      // Call 1 (planner) returns JSON plan; Call 2 (synthesis) duplicates its answer.
      if (callIndex === 1) {
        return JSON.stringify({
          needs_live_data: true,
          place: "Cuba",
          country: "CU",
          state: "",
          query: "Cuba",
          tools: ["get_earthquakes"],
          layers: ["earthquakes"],
        });
      }
      const user = ((body.messages as Array<{ role: string; content: string }>) ?? []).at(-1)?.content ?? "";
      assert.match(user, /UNTRUSTED TOOL DATA/);
      assert.match(user, /get_earthquakes/);
      const answer = "Observed from GEV earthquakes feed: sample quake data retrieved for Cuba.";
      return `${answer}\n\n${answer}`;
    },
  });

  const config = testConfig({ dir, localUrl: fake.url, checkout });
  config.tools.local_planner = true;
  const runtime = await createRuntime(config);
  runtime.display.noteConsole("c-plan");

  // Auto-acknowledge pending display view as the console iframe would.
  const ackTimer = setInterval(() => {
    const snap = runtime.display.snapshot("c-plan");
    if (snap.pending) {
      runtime.display.reportApplied("c-plan", {
        id: snap.pending.id,
        ok: true,
        steps: [
          { step: "camera", ok: true },
          { step: "set_layer_visibility", ok: true },
        ],
      });
    }
  }, 15);

  try {
    const result = await runtime.engine.ask({
      conversation_id: "c-plan",
      text: "Jarvis, were there any earthquakes near Cuba?",
    });
    assert.ok(result.metadata.tools_used.includes("get_earthquakes"));
    assert.ok(result.metadata.tools_used.includes("show_on_map"));
    const snap = runtime.display.snapshot("c-plan");
    assert.ok(snap.last_view);
    assert.equal(Math.round(snap.last_view!.camera.lat), 22);
    assert.equal(result.text, "Observed from GEV earthquakes feed: sample quake data retrieved for Cuba.");
    // Neither planner nor synthesis sent the 31-tool JSON schema blob.
    for (const req of fake.requests) {
      assert.equal(req.tools, undefined);
    }
  } finally {
    clearInterval(ackTimer);
    await runtime.close();
    await fake.close();
  }
});

test("local planner falls back to heuristics when model outputs non-JSON prose and blocks hallucinated live claims if tools fail", async () => {
  const dir = tempDir();
  const fake = await startFakeOpenAI({
    model: "qwen4-ud-iq2xxs",
    reply: () =>
      "I checked the live outage tool and it returned 326,915+ rows with no power outages reported near home.",
  });

  const config = testConfig({ dir, localUrl: fake.url, checkout: `${dir}/missing-gev` });
  config.tools.allowlist = ["get_earthquakes", "show_on_map"];
  config.tools.local_planner = true;
  const runtime = await createRuntime(config);
  const result = await runtime.engine.ask({
    conversation_id: "c-fail",
    text: "Any earthquakes near Cuba right now?",
  });
  assert.doesNotMatch(result.text, /326,915|I checked the live/i);
  assert.match(result.text, /could not check live sources|unavailable/i);
  await runtime.close();
  await fake.close();
});
