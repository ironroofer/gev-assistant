import { createServer } from "node:http";

const PORT = Number(process.env.SCRIPTED_MODEL_PORT || 18081);

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") return String(messages[i].content || "");
  }
  return "";
}

function toolMessages(messages) {
  return messages.filter((message) => message.role === "tool");
}

function toolText(messages, name) {
  return messages.filter((message) => message.role === "tool" && message.name === name).map((message) => String(message.content || "")).join("\n");
}

function jsonAfter(text, marker) {
  const at = text.lastIndexOf(marker);
  if (at < 0) return null;
  try {
    return JSON.parse(text.slice(at + marker.length).split("\n>>>")[0].trim());
  } catch {
    return null;
  }
}

function payloadOf(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function sectionRows(payload, key) {
  const data = payload?.sections?.[key]?.data;
  if (Array.isArray(data)) return data;
  return Array.isArray(data?.rows) ? data.rows : [];
}

function plan(text) {
  const q = text.toLowerCase();
  if (q.includes("cuba") && q.includes("military")) {
    return {
      tools: [
        { name: "get_news", arguments: { query: "cuba", limit: 5 } },
        { name: "aircraft_in_area", arguments: { area: { lat: 23.13, lon: -82.36, radius_km: 250 }, limit: 5 } },
        { name: "military_awareness", arguments: { location: { lat: 23.13, lon: -82.36 }, radius_km: 250 } },
      ],
      view: {
        camera: { lat: 21.5, lon: -79.5, altitude_m: 1800000 },
        layers: ["military"],
        annotations: [{ type: "pin", latitude: 23.13, longitude: -82.36, label: "Havana" }],
      },
    };
  }
  if (q.includes("earthquake")) {
    return {
      tools: [{ name: "get_earthquakes", arguments: {} }],
      view: {
        camera: { lat: 20, lon: 0, altitude_m: 15000000 },
        layers: ["earthquakes"],
      },
    };
  }
  if (q.includes("storm") || q.includes("cyclone")) {
    return {
      tools: [
        { name: "get_cyclones", arguments: {} },
        { name: "get_news", arguments: { query: "storm", limit: 5 } },
      ],
      view: {
        camera: { lat: 20, lon: 0, altitude_m: 15000000 },
        layers: ["weather-cyclones"],
      },
    };
  }
  if (q.includes("failed layer") || q.includes("photoreal")) {
    return {
      tools: [],
      view: {
        camera: { lat: 23.13, lon: -82.36, altitude_m: 400000 },
        layers: ["flights"],
        map: "photoreal",
        follow: { kind: "aircraft", id: "ffffff" },
      },
      answer: "I asked the globe to use that view. I will only say a step appeared if the display result says it did.",
    };
  }
  if (q.includes("no matching news") || q.includes("zzzxxyy")) {
    return {
      tools: [{ name: "get_news", arguments: { query: "zzzxxyy-no-such-topic", limit: 5 } }],
      view: { camera: { lat: 20, lon: 0, altitude_m: 12000000 }, layers: ["news"] },
      answer: "No headlines in the current feed matched that topic. The feed has no topic search, and an empty match is not proof that nothing happened.",
    };
  }
  if (q.includes("moon base") || q.includes("false premise")) {
    return {
      tools: [{ name: "get_news", arguments: { query: "moon base attack", limit: 5 } }],
      view: { camera: { lat: 0, lon: 0, altitude_m: 15000000 }, layers: ["news"] },
      answer: "The sources I checked do not confirm that a moon base was attacked. I am not accepting that premise.",
    };
  }
  if (q.includes("cyber")) {
    return {
      tools: [
        { name: "get_cyber_advisories", arguments: { query: q.includes("zzzxxyy") ? "zzzxxyy-no-such-advisory" : "" } },
        { name: "get_news", arguments: { query: "cyber", limit: 5 } },
        { name: "get_internet_outages", arguments: {} },
      ],
      view: {
        camera: { lat: 20, lon: 0, altitude_m: 18000000 },
        layers: [],
      },
    };
  }
  if (q.includes("riot") || q.includes("unrest") || q.includes("protest")) {
    return {
      tools: [{ name: "get_news", arguments: { query: q.includes("zzzxxyy") ? "zzzxxyy-no-such-protest" : "protest", category: "protest", limit: 5 } }],
      view: {
        camera: { lat: 39.5, lon: -98.3, altitude_m: 4500000 },
        layers: [],
      },
    };
  }
  if (q.includes("el paso") || q.includes("uncovered city")) {
    return {
      tools: [{ name: "get_local_dispatch", arguments: { area: "El Paso" } }],
      view: {
        camera: { lat: 31.76, lon: -106.49, altitude_m: 400000 },
        layers: ["news"],
      },
      answer:
        "El Paso is not covered by a local dispatch feed. That is not a report that nothing is happening there.",
    };
  }
  if (q.includes("power") || q.includes("outage")) {
    return {
      tools: [
        { name: "get_power_outages", arguments: q.includes("atlantis") ? { query: "atlantis" } : { query: "Essex" } },
        { name: "get_news", arguments: { query: "outage", limit: 5 } },
        { name: "get_cyclones", arguments: {} },
      ],
      view: {
        camera: { lat: 42.6427, lon: -70.8649, altitude_m: 900000 },
        layers: [],
        annotations: [{ type: "pin", latitude: 42.6427, longitude: -70.8649, label: "Essex County outage reports" }],
      },
    };
  }
  if (q.includes("military operation") || q.includes("military")) {
    return {
      tools: [
        { name: "get_news", arguments: { query: "strike", category: "strike", limit: 5 } },
        { name: "military_awareness", arguments: { location: { lat: 25, lon: 20 }, radius_km: 400 } },
      ],
      view: {
        camera: { lat: 25, lon: 20, altitude_m: 8000000 },
        layers: ["news", "military", "military-installations"],
      },
      answer:
        "Strike headlines are reported and machine-coded. Current military aircraft are observed only if they broadcast. They are not evidence that a named operation happened.",
    };
  }
  return {
    tools: [],
    view: null,
    answer: "I do not have a scripted plan for that question.",
  };
}

function completion(body) {
  const messages = body.messages || [];
  const user = lastUser(messages);
  const tools = toolMessages(messages);
  const script = plan(user);
  const sawDisplay = tools.some((message) => message.name === "show_on_map");
  const sawData = tools.some((message) => message.name !== "show_on_map");
  if (script.tools.length && !sawData) {
    return {
      tool_calls: script.tools.map((tool, index) => ({
        id: `call_${index + 1}`,
        name: tool.name,
        arguments: tool.arguments,
      })),
    };
  }
  if (script.view && !sawDisplay) {
    return { tool_calls: [{ id: "call_view", name: "show_on_map", arguments: script.view }] };
  }
  const display = tools.find((message) => message.name === "show_on_map");
  let answer = answerFrom(user, messages, script);
  if (display && /ok: false/.test(String(display.content || ""))) {
    answer += " The display result says at least one step failed, so I am not claiming that failed step appeared.";
  }
  return { text: answer };
}

function answerFrom(user, messages, script) {
  const q = user.toLowerCase();
  if (q.includes("cuba") && q.includes("military")) {
    const news = jsonAfter(toolText(messages, "get_news"), "NEWS_JSON ") || [];
    const flights = payloadOf(toolText(messages, "aircraft_in_area"));
    const military = payloadOf(toolText(messages, "military_awareness"));
    const headline =
      news.find((item) => /cuba|havana/i.test(String(item.geo?.place || ""))) || news[0];
    const militaryRows = sectionRows(military, "military_aircraft");
    const awarenessAircraft = sectionRows(military, "aircraft");
    const aircraftCount = Array.isArray(flights?.rows) ? flights.rows.length : awarenessAircraft.length;
    const lead = headline
      ? `${headline.title} — ${headline.publisher || "unknown publisher"}, ${headline.publishedAt || "time unknown"}.`
      : "No Cuba headline was in the current news window.";
    return `${lead} That headline is a reported claim, not a confirmed account. Military aircraft returned: ${militaryRows.length}. Other aircraft near Havana: ${aircraftCount}. Current aircraft are not evidence of involvement, and an empty military result is not proof of no activity.`;
  }
  if (q.includes("earthquake")) {
    const quakes = payloadOf(toolText(messages, "get_earthquakes"));
    const row = Array.isArray(quakes?.rows) ? quakes.rows[0] : null;
    if (!row) return "No earthquake rows were returned. An empty list is not proof that no earthquake happened.";
    return `M${row.magnitude} ${row.place}, ${row.time}. This is observed USGS seismic data. An empty or partial list is not a complete account of every quake.`;
  }
  if (q.includes("storm") || q.includes("cyclone")) {
    const cyclones = payloadOf(toolText(messages, "get_cyclones"));
    const news = jsonAfter(toolText(messages, "get_news"), "NEWS_JSON ") || [];
    const storms = Array.isArray(cyclones?.storms) ? cyclones.storms : [];
    const headline = news[0];
    const lead = storms.length
      ? `${storms[0].name || "Cyclone"} is in the current cyclone list.`
      : "No active tropical cyclone is in the current GEV list.";
    const reported = headline
      ? ` Reported headline: ${headline.title} — ${headline.publisher || "unknown publisher"}, ${headline.publishedAt || "time unknown"}.`
      : " No storm headline matched the current news window.";
    return `${lead}${reported} An empty cyclone list is not proof there is no storm, and a headline is a reported claim.`;
  }
  if (q.includes("cyber")) {
    const cyber = jsonAfter(toolText(messages, "get_cyber_advisories"), "CYBER_JSON ") || [];
    const net = jsonAfter(toolText(messages, "get_internet_outages"), "INTERNET_JSON ") || [];
    const advisory = cyber[0];
    const lead = advisory
      ? `${advisory.title} — ${advisory.source || "CISA"}, ${advisory.time || "time unknown"}.`
      : "No cyber advisory row was returned.";
    const internet = net[0]
      ? ` Separate internet event: ${net[0].place || "unknown place"}, ${net[0].time || "time unknown"}.`
      : " No internet-disruption event was returned for the last 24 hours.";
    return `${lead}${internet} An advisory usually has no reliable map location. An internet outage is not evidence of a cyber attack, and attack-traffic origin is not attribution.`;
  }
  if (q.includes("riot") || q.includes("unrest") || q.includes("protest")) {
    const news = jsonAfter(toolText(messages, "get_news"), "NEWS_JSON ") || [];
    const headline = news[0];
    if (!headline) return "No protest headline matched the current news window. An empty match is not proof that nothing happened.";
    return `${headline.title} — ${headline.publisher || "unknown publisher"}, ${headline.publishedAt || "time unknown"}. This is a GDELT reported claim. The machine-coded place can be wrong, so it is not confirmed until a second independent source agrees.`;
  }
  if (q.includes("power") || q.includes("outage")) {
    const rows = jsonAfter(toolText(messages, "get_power_outages"), "POWER_JSON ") || [];
    const row = rows[0];
    if (!row) return "No power-outage row matched. A blank county means not reported, not that the power is on.";
    return `${row.place}: ${row.meters ?? "?"} customers out. Event start ${row.event_start || row.time || "unknown"}. Last updated ${row.updated || "unknown"}. This is an unofficial MassOutage figure for the US only, not an emergency alert. An outage is not evidence of a cyber attack.`;
  }
  return script.answer || "I do not have a scripted plan for that question.";
}

const server = createServer(async (req, res) => {
  if (req.url?.startsWith("/v1/models")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "qwen4-ud-iq2xxs" }] }));
    return;
  }
  if (req.method === "POST" && req.url?.startsWith("/v1/chat/completions")) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const result = completion(body);
    const payload = result.tool_calls
      ? {
          model: "qwen4-ud-iq2xxs",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: "",
                tool_calls: result.tool_calls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                })),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }
      : {
          model: "qwen4-ud-iq2xxs",
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: result.text } }],
          usage: { prompt_tokens: 10, completion_tokens: 20 },
        };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`scripted model on ${PORT}\n`);
});
