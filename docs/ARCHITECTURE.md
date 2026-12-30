# GEV + Jarvis System Architecture Review

> **Purpose:** Complete architecture snapshot of the **God's Eye View (GEV) + Jarvis** situational-awareness assistant as deployed after adding local Whisper push-to-talk. Prepared for external architectural review and improvement suggestions.
>
> **Public copy:** This repository is a sanitized copy. The local county dispatch adapter, local alert zones, home location, and machine-specific installer and rollback scripts are left out. The four Texas metro dispatch feeds are included as public examples.
>
> **Status legend used throughout:**
> - **Live** — Deployed and enabled. Verification limits are noted in sections 11 and 12.
> - **Built but off** — Implemented and unit-tested in the codebase, disabled in live configuration.
> - **Planned** — Not yet implemented; on the roadmap.

---

## 1. Goals & Intended Use Cases

Jarvis is a voice-and-text situational-awareness companion paired with an unmodified **God's Eye View (GEV)** geospatial dashboard.

- **Primary goal:** Provide fast, grounded answers to real-time world and local situational questions (weather, power outages, internet outages, cyber advisories, earthquakes, wildfires, flights, vessels, satellites, traffic, news, and local emergency/dispatch alerts) while synchronizing the GEV 3D map to the subject under discussion.
- **Local-first & privacy-preserving:** Run everyday speech-to-text, tool execution, and LLM inference on local household hardware without requiring paid cloud API subscriptions. Keep private/local context (such as the configured home area and camera and license-plate-reader lookup tools) off third-party cloud providers by default.
- **Non-invasive GEV integration:** Never modify the upstream GEV source checkout; layer framing, map control, and display-unit normalization (Fahrenheit) strictly at runtime/serve-time so upstream updates remain clean and rollback is trivial.
- **Intended daily use cases:**
  - Quick local situational checks ("What's going on near home?", "Any NWS weather alerts or power outages around here?").
  - Regional/global event briefings ("What's happening in Cuba?", "Recent California earthquakes", "Latest CISA cyber advisories").
  - Map-driven exploration ("Show me the Strait of Hormuz on the map", automatic camera fly-to and evidence cards tied to tool results).
  - Conversational investigation: the user mentions something they heard (for example a military operation in another country) and the assistant pulls news, checks flight activity, and highlights what is relevant. Required scenarios include cyber attacks, riots, power outages, and military operations.
  - All models should be able to query the same public data the user sees on the map.
  - Hands-light desktop console interaction via push-to-talk voice (with wake word and spoken replies planned).

---

## 2. Component Overview

```mermaid
flowchart LR
  subgraph HostA["Desktop Host (2019 Intel iMac, 8 GB)"]
    Browser["Browser Console<br/>(Split-pane UI + Push-to-Talk Mic)"]
    Jarvis["Jarvis Server (Node.js / TS)<br/>Loopback HTTP API + SSE Display Hub"]
    Whisper["whisper.cpp Server (x86_64)<br/>Loopback STT (ggml-small.en)"]
    GEV["Unmodified GEV App (Vite)<br/>+ Serve-Time Fahrenheit Wrapper"]
    MCP["GEV MCP Tool Process<br/>(stdio JSON-RPC)"]

    Browser -- "HTTP /v1/ask, /v1/transcribe<br/>SSE /v1/display/stream" --> Jarvis
    Browser -- "iframe + postMessage<br/>(loopback embed)" --> GEV
    Jarvis -- "16 kHz mono WAV<br/>(loopback HTTP)" --> Whisper
    Jarvis -- "stdio MCP calls<br/>(temp -> °F normalized)" --> MCP
    MCP -- "HTTP API" --> GEV
    Jarvis -- "HTTP /api/news/feed" --> GEV
  end

  subgraph HostB["Inference Host (M4 Mac mini, 16 GB)"]
    Relay["Pinned-TLS LAN Relay<br/>(Bearer token + client allowlist)"]
    Llama["llama.cpp Server<br/>(Qwen 35B-A3B 2-bit GGUF)"]
    Relay --> Llama
  end

  subgraph Public["Public Data Providers (Read-Only HTTP)"]
    PubFeeds["ORNL ODIN, MassOutage, IODA,<br/>CISA RSS/KEV, NWS, FEMA IPAWS,<br/>Metro Dispatch Feeds"]
  end

  subgraph OptionalCloud["Optional Cloud Targets (Built but off)"]
    Cloud["ChatGPT Plan OAuth / Grok API /<br/>Third OpenAI-Compat / Assistant Webhook"]
  end

  Jarvis -- "HTTPS (pinned cert + token)<br/>/v1/chat/completions" --> Relay
  Jarvis -- "Cached HTTPS GET" --> PubFeeds
  Jarvis -. "Disabled in live config" .-> Cloud
```

### Component Status Matrix

| Component | Role | Status |
|---|---|---|
| **Unmodified GEV dashboard** | 3D globe, live feeds, news API, MCP tool server | **Live** |
| **Serve-time Fahrenheit wrapper** | Vite plugin converting 14 °C display points to °F without editing GEV files | **Live** |
| **Jarvis Node.js server** | Router, two-step local planner, tool registry, SSE display hub, web console | **Live** |
| **Pinned-TLS LAN LLM relay + llama.cpp** | Serves quantized local Qwen model from M4 Mac mini to iMac | **Live** |
| **Local Whisper STT (`whisper.cpp`)** | Loopback speech-to-text server (`ggml-small.en.bin`) + browser push-to-talk | **Live** |
| **Direct public-source adapters** | Power, internet, cyber, NWS, IPAWS, metro dispatch | **Live** |
| **Cloud adapters (ChatGPT Plan, Grok, Third-party OpenAI)** | Escalation for complex/second-opinion prompts | **Built but off** |
| **Assistant handoff webhook + MCP reply server** | Two-way delegation to an external personal assistant | **Built but off** |
| **Cloudflare Radar outage annotations** | Optional outage feed (requires API token) | **Built but off** |
| **Always-on wake word, TTS, phone access, persistent history** | Hands-free voice, mobile reachability, cross-restart memory | **Planned** |

---

## 3. End-to-End Request Flow

### Text Query Flow (**Live**)
1. User enters a question in the Jarvis console (`GET /console`), which displays GEV in an embedded iframe alongside the chat/evidence drawer.
2. Console sends `POST /v1/ask` with `{ conversation_id, text, route, speech, private }`.
3. **Host & auth middleware** verifies loopback origin/Host header (and bearer token if ever bound non-loopback).
4. **Router** classifies the request:
   - Deterministic commands (status, help, time, route checks) are answered immediately without invoking any model.
   - Explicit route overrides or complexity/second-opinion rules select a target model; with cloud models disabled, non-deterministic requests route to `local`.
5. **Engine + Local Planner** executes a bounded two-step loop:
   - *Step 1 (Plan):* Compact prompt asks the local model for a tiny JSON plan (`{ tools: [...], place, needs_live_data }`), with deterministic regex/gazetteer fallback if the model emits invalid JSON or omits obvious live tools.
   - *Step 2 (Execute):* Jarvis runs up to 3 allowlisted tools in parallel (each subject to timeout, caching, temperature °C→°F normalization, and result-size clipping) and emits map camera/highlight commands via `show_on_map` to the SSE display hub.
   - *Step 3 (Synthesize):* Tool outputs are wrapped in `UNTRUSTED TOOL DATA` delimiters and passed back to the local model with strict grounding rules. Post-processing applies `deduplicateAnswer` and `guardUncheckedLiveAnswer` (refusing to fabricate live facts if no tool succeeded).
6. Console renders the concise answer, updates the Evidence panel (source names, timestamps, links), and forwards map commands from SSE (`/v1/display/stream`) to the GEV iframe via `postMessage`.

### Push-to-Talk Voice Flow (**Live**)
1. User clicks **Talk** in the console; browser calls `navigator.mediaDevices.getUserMedia({ audio: true })`.
2. Browser captures audio in memory via Web Audio API, enforces a 20-second hard cap, releases the mic track immediately on stop, and downsamples to **16 kHz mono 16-bit PCM WAV** in browser memory.
3. Browser `POST`s raw WAV bytes to `POST /v1/transcribe`.
4. Jarvis validates WAV headers, byte/duration limits (`<= 20 s`, `<= 700 KB`), and RMS energy; silent clips short-circuit in ~4 ms without calling Whisper.
5. Non-silent WAV bytes are forwarded in memory over loopback HTTP to `whisper-server /inference` with a domain prompt bias (`"Jarvis, God's Eye View, ..."`). Audio is never written to disk or logged.
6. Whisper returns text; Jarvis strips noise tokens (`[BLANK_AUDIO]`, etc.) and returns `{ text, silent, duration_s, elapsed_ms }`.
7. Console shows the transcript and auto-submits it to `POST /v1/ask` as a normal text question (`speech: false`, since replies are not spoken yet).

---

## 4. Model Routing: As Designed vs. As Live

| Route / Adapter | Designed Purpose | Live State | Notes |
|---|---|---|---|
| **Deterministic** | Status, model readiness, help, simple local commands | **Live** | Zero LLM latency; always checked first. |
| **Local (`openai_compatible`)** | Default workhorse for everyday Q&A, local/live tool planning, and synthesis | **Live** | Routes over pinned-TLS LAN relay to quantized Qwen (`35B-A3B`, 2-bit GGUF) on M4 Mac mini. |
| **ChatGPT Plan (`chatgpt_plan`)** | Primary `complex_target` and `second_opinion_target` (prompts >= 400 chars or >= 80 words, or explicit complex/second-opinion requests) | **Built but off** | OAuth PKCE flow, token store, and adapter implemented; disabled until user signs in. |
| **Grok API (`openai_compatible`)** | Optional cloud escalation with monthly USD spend cap tracking | **Built but off** | Spend ledger and adapter built; disabled to honor no-paid-API default. |
| **Third OpenAI-compatible** | Generic cloud fallback with monthly USD spend cap | **Built but off** | Disabled in live config. |
| **External Assistant Handoff (`grok_bot_webhook`)** | Triggered by explicit connect/disconnect phrases; delegates multi-step tasks via webhook and receives replies via loopback MCP listener | **Built but off** | Full webhook client, hourly rate cap (30/hr), mailbox, and MCP reply server built; disabled. |

**Fallback behavior as live:** Because all cloud adapters are disabled, any query that would normally escalate to `complex` or `second_opinion` either falls back to `local` or clearly reports that cloud models are off, depending on whether the user forced a cloud route.

---

## 5. Local Planner & Tool Selection

Passing all 32 tool JSON schemas (~24 KB / ~8,200 prompt tokens) directly to a heavily quantized 2-bit local model caused severe prompt overload, slow inference, and unreliable native function calling. Jarvis solves this with a **two-step local planner** (`src/local-planner.ts`, `src/engine.ts`):

1. **Compact planning prompt:** Instead of full JSON schemas, the planner receives a concise tool catalog (names + 1-line hints) and must output a minimal JSON object selecting at most 3 tools and an optional geographic target.
2. **Deterministic safety net:**
   - Regex classifiers (`LIVE_DATA_RE`, `NEAR_HOME_RE`) detect when a question requires live data or refers to the configured home area (20-mile radius).
   - A built-in gazetteer maps common regions/cities to coordinates and map altitudes so `show_on_map` and geo-scoped tools work reliably even when the small model omits coordinates.
   - If the local model fails to emit valid JSON or omits an obvious live tool for a live-data question, heuristic planning supplies the appropriate allowlisted tool(s).
3. **Bounded execution & grounding:**
   - Tool execution is strictly allowlisted, parallelized (up to 3 tools per turn), timeout-bounded (15 s default per tool), and clipped (`8,000` chars max per result).
   - Tool outputs are wrapped in explicit `UNTRUSTED TOOL DATA` markers to resist prompt injection from external feeds (news headlines, dispatch descriptions, RSS items).
   - Synthesis post-processors strip duplicate sentences/paragraphs (`deduplicateAnswer`) and prevent hallucinated live facts if all live tools failed (`guardUncheckedLiveAnswer`).

---

## 6. Tool & Data-Source Catalog

### A. Direct Jarvis Public-Source Tools (**Live**, except Cloudflare Radar)

| Tool | Upstream Provider(s) | Cache / Refresh TTL | Notes |
|---|---|---|---|
| `get_power_outages` | ORNL ODIN county outage dataset + MassOutage API | ODIN: **15 min**; MassOutage: **5 min** (drops records > 36 h stale) | Uses bundled county points (U.S. Census Gazetteer) for map placement. |
| `get_internet_outages` | Georgia Tech IODA v2 outage events (last 24 h) | **5 min** | Filterable by country code. |
| `get_cyber_advisories` | CISA Cybersecurity Advisories RSS (`all.xml`) | **15 min** | Keyword-filterable. |
| `get_cloudflare_radar` | Cloudflare Radar outage annotations (7 d) | Uncached (**Built but off**) | Stays off unless `CLOUDFLARE_API_TOKEN` is configured. |
| `get_local_dispatch` | Major metro active-incident and open-data dispatch feeds (Houston, Dallas, Austin, San Antonio). The deployed local county adapter is omitted from this copy. | **2–5 min** per feed | Street addresses coarsened before model/display use. The home-radius lookup (20 miles by default) only matches rows with coordinates, which most feeds lack. Calls are listed rather than pinned. |
| `get_nws_alerts` | National Weather Service active alerts API (local zones + state area) | **1 min** | Live severe weather watches/warnings. |
| `get_ipaws_archive` | FEMA OpenFEMA IPAWS Archived Alerts (latest 100) | **15 min** | Historical/recent emergency alert archive. |
| `get_news` | Local GEV `/api/news/feed` (today's items, up to 200) | Delegated to GEV (plus 30 s tool cache) | Supports category and coarse lat/lon filtering. |
| `show_on_map` | Jarvis SSE Display Hub -> GEV iframe | Real-time (no cache) | Moves camera, sets zoom/altitude, highlights layers/evidence. |

### B. GEV MCP Allowlisted Tools (**Live**, via stdio MCP to GEV)
Default tool-layer cache TTL: **30 s**; per-call timeout: **15 s**. All temperature fields/strings from GEV tools are normalized from °C to °F (`src/tools/temperature.ts`) before reaching the model, cache, or evidence drawer.

- **Hazards & weather:** `get_earthquakes`, `get_active_fires`, `get_fire_perimeters`, `get_cyclones`, `get_terrain_height`
- **Air, maritime & space:** `aircraft_in_area`, `find_aircraft`, `get_aircraft_track`, `get_aircraft_info`, `vessels_in_area`, `find_vessel`, `get_vessel_track`, `satellites_overhead`, `next_satellite_pass`, `get_recent_launches`
- **Infrastructure & mobility:** `get_traffic_flow`, `find_submarine_cables`, `find_infrastructure`, `find_military_installations`, `get_map_features`
- **Composite briefs & utilities:** `situation_brief`, `military_awareness`, `echo_note`

### C. Private Tools (**Restricted / Off for Cloud**)
- `find_cctv_cameras`, `find_alpr_cameras`, `get_cctv_snapshot` — segregated in `tools.private_tools` and blocked from cloud routing unless explicitly permitted.

---

## 7. Map Control, Embedding & Fahrenheit Wrapper

- **Unmodified GEV checkout:** Deployment verifies the GEV source tree hash before and after install (5,295 files, byte-identical).
- **Loopback framing:** GEV runs with `GEV_EMBED_FRAME_ANCESTORS` restricted strictly to the Jarvis loopback console origin, allowing the console to embed GEV in an iframe without opening clickjacking exposure to other origins.
- **Display Hub (`src/display/*`):** Maintains per-session map state and evidence cards. When Jarvis calls `show_on_map` or completes geo-located tools, it pushes structured display updates over SSE (`/v1/display/stream`). The console forwards camera/layer commands into the GEV iframe via `postMessage` and renders clickable evidence cards alongside the chat.
- **Serve-time Fahrenheit normalization (`integrations/gev-fahrenheit.config.mjs`):**
  - A Vite config wrapper loaded only at serve time intercepts and transforms 14 user-visible Celsius display points in GEV's frontend bundles (cockpit briefing, local conditions, place details, map weather panel + feels-like, wind inspection/presentation, temperature legend `-40..122°F` with `32°F` freezing marker, and weather tool summary).
  - Designed to **fail safe**: if an upstream GEV update changes a target snippet, the transform logs a warning and falls back to Celsius rather than breaking the UI.
  - Paired with Jarvis-side °C→°F conversion (`src/tools/temperature.ts`) so spoken/typed answers and map overlays agree on units.

---

## 8. Voice Pipeline (Whisper Push-to-Talk — **Live**)

- **Runtime:** Official `whisper.cpp` (`v1.9.6`) compiled from source as a static `x86_64` binary targeting macOS 15 with AVX/AVX2/FMA/F16C and Apple Accelerate BLAS (Metal disabled for Intel CPU stability; zero Homebrew or Xcode CLI tools required on the target desktop).
- **Model:** Single downloaded English model, `ggml-small.en.bin` (465 MB), running with 4 CPU threads.
- **Service isolation:** Managed as a user launch service bound strictly to **loopback only**; Jarvis rejects any non-loopback `whisper_url` at validation time.
- **Browser capture & guardrails:**
  - Push-to-talk button with explicit `Talk` -> `Stop (Ns)` -> `Transcribing…` states and status indicator.
  - Hard 20-second recording cap, 700 KB payload cap, and immediate mic track release upon stop.
  - Explicit UI feedback for denied/unavailable microphone permissions and silent clips.
  - Audio exists only in memory (browser RAM -> loopback HTTP body -> Whisper RAM); nothing is persisted to disk or written to logs.
  - Lightweight domain prompt biasing improves recognition of `"Jarvis"`, `"God's Eye View"`, and common topic/place names without extra latency.
- **Explicit scope boundaries:** No always-on wake word, no TTS output, and no additional speech models are installed.

---

## 9. Deployment & Hardware Class

- **Desktop / Console Host:** `2019 Intel iMac, 8 GB` RAM (x86_64, macOS, no Xcode CLI tools, no Homebrew; standalone Node.js runtime). Hosts GEV, Jarvis server, and `whisper-server` as managed user background services.
- **Local LLM Inference Host:** `M4 Mac mini, 16 GB` unified memory. Runs `llama.cpp` serving the quantized Qwen model behind a pinned-TLS LAN relay.
- **Packaging & rollback:**
  - Self-contained installer script bundles the Jarvis application and Fahrenheit wrapper, preserves local runtime config (home area, relay settings, voice settings) across redeploys, verifies GEV source-tree integrity via SHA-256 manifest, and enforces loopback-only listeners for Jarvis and Whisper.
  - Dedicated rollback script cleanly restores the pre-deploy GEV service config, removes the Fahrenheit wrapper, and stops/unloads both Jarvis and Whisper services.

---

## 10. Security & Privacy Design (Conceptual)

- **Loopback-first attack surface:** Jarvis and Whisper bind strictly to loopback. Non-loopback binding is refused by startup code unless an access token is configured. Incoming requests validate the `Host` header to mitigate DNS rebinding.
- **Authenticated LAN inference:** Cross-host LLM calls between the desktop host and inference host use TLS with certificate pinning, bearer authentication, and client-allowlist enforcement, exposing only `/v1/models` and `/v1/chat/completions` for the single local model.
- **Privacy boundaries for cloud escalation:**
  - Home area coordinates live only in the local runtime config (excluded from source control and patches).
  - Dispatch street addresses are coarsened before entering prompts or UI evidence.
  - Private queries and private tools (`find_cctv_cameras`, `find_alpr_cameras`, `get_cctv_snapshot`) are blocked from cloud adapters by default (`allow_private_cloud: false`).
  - Content logging is off by default (`log_contents: false`), and voice audio is never retained.
- **Prompt-injection mitigation:** External tool outputs are explicitly fenced as `UNTRUSTED TOOL DATA`, tool rounds are bounded, and only allowlisted tools can execute.
- **Cost safety:** Cloud adapters are disabled by default; when enabled, API-key adapters enforce a configurable monthly spend cap.

---

## 11. Testing & Measured Performance

### Automated Verification
- **65 offline tests passing** in this copy, with 3 live-network tests skipped by default. Coverage includes routing decisions, local two-step planner & heuristic fallback, temperature °C→°F conversion, address coarsening, privacy/cloud blocking, pinned-TLS relay client, loopback/host/token auth, console HTML/SSE behavior, external assistant handoff, local alert parsing, and Whisper WAV validation/silence/length-limit/loopback enforcement.

### Measured Live Performance (on 2019 Intel iMac, 8 GB + M4 Mac mini, 16 GB)
- **Whisper STT (`ggml-small.en.bin`, 4 threads, generated speech via macOS `say`):**
  - 2.42 s clip -> **2,278 ms** end-to-end through `POST /v1/transcribe` (**2,224 ms** Whisper compute, ~0.92x real-time) with exact transcription.
  - 1.0 s silent clip -> **4 ms** short-circuit (`silent: true`, zero Whisper compute).
  - *Note:* Verified end-to-end with synthesized speech; live physical microphone hardware in the browser has not yet been tested.
- **Full voice-to-answer turn (`/v1/transcribe` -> `/v1/ask` with live weather tool + local Qwen synthesis):**
  - ~2.3 s transcription + ~21.3 s planning/tool/synthesis = **~23.6 s total** (varies with tool count and local LLM load).
- **Earlier live text questions (same planner):** military/news 26 s (included a model reload), power outages 14 s, earthquakes 11 s, cyber advisories 120 s (cause not diagnosed).
- **Memory footprint on 8 GB desktop host:**
  - `whisper-server`: ~408 MB RSS idle, **~794 MB RSS** post-inference.
  - Jarvis Node.js server: **~78 MB RSS**.
  - Overall desktop host memory free after full stack + inference: **~52%** (minimal swap usage).

---

## 12. Known Gaps & Limitations

1. **8 GB desktop memory headroom:** Running GEV (Vite/browser), Jarvis, and `whisper-server` (~794 MB RSS active) simultaneously leaves ~52% free memory today, which is comfortable, but leaves limited headroom for heavy browser tabs or additional local models on the desktop host.
2. **2-bit local LLM latency & reasoning ceiling:** A 2-bit quantized 35B-A3B model handles short tool plans and concise briefings well, but multi-step synthesis takes ~15–25 s and struggles with complex multi-source reasoning without cloud escalation.
3. **In-memory-only conversation state:** Conversations are held in RAM and lost on service restart; there is no long-term history or cross-session memory yet.
4. **Live microphone untested:** Browser `getUserMedia` capture and downsampling are unit-tested on the server side and verified with synthesized WAVs, but real room acoustics / hardware mic input still needs live user testing.
5. **Fragile upstream scrape feeds:** Some metro dispatch feeds rely on HTML/ASP.NET parsing or public open-data portals that can change markup or throttle without notice.
6. **Serve-time Fahrenheit patching:** Regex/string transforms in the Vite wrapper are safe-failing, but major upstream GEV UI refactors could cause individual widgets to revert to Celsius until patterns are updated.
7. **Single-client loopback console:** Currently accessible only from the desktop host's own browser; no authenticated LAN/mobile UI yet.
8. **Planner coverage:** The planner is single-pass. In one live test a military question fetched only news and skipped the military aircraft tool. The anti-fabrication guard is pattern-based, and the model has made small errors such as wrong time conversions.
9. **Map integration limits:** Jarvis cannot see the user's own drags or clicks on the map, and GEV's Smart Layers can turn unrelated layers back on. The live console has not had an automated visual browser check on the host.
10. **Shared inference host:** The inference host holds one model in memory and is also used for separate chat, so switching models adds delay. Its free memory is typically around 10%.
11. **No feed history:** Fetched data is cached in memory only and replaced on refresh, so the assistant cannot compare against earlier days.

---

## 13. Planned Roadmap Items

| Item | Status | High-Level Scope |
|---|---|---|
| **ChatGPT Plan sign-in** | Built but off | Enable OAuth PKCE sign-in so complex/second-opinion queries escalate cleanly without per-token API billing. |
| **Grok API routing** | Built but off | Optional fast cloud escalation under strict monthly spend cap for real-time synthesis. |
| **Always-on wake word** | Planned | Lightweight local wake-word detection, with one phrase for Jarvis and a second for the external assistant, to trigger recording hands-free without continuous cloud streaming. |
| **Local TTS (spoken replies)** | Planned | Fast, natural spoken answers (leveraging `speech: true` concise formatting already wired into `/v1/ask`). |
| **Phone / remote access** | Planned | Authenticated access to Jarvis + GEV from mobile devices without exposing unauthenticated ports. |
| **External assistant handoff** | Built but off | Enable webhook + MCP reply bridge so Jarvis can delegate deep research or personal-ops tasks to a primary assistant. |
| **Persistent conversation history** | Planned | Possible local history of conversations and selected feeds, with retention controls. Not yet decided. |

---

## 14. Questions for the Reviewer (Astra)

1. **Latency vs. accuracy on the 2-step local planner:** Right now a live query makes two sequential calls to the local 2-bit model (plan JSON -> synthesize) plus tool latency (~21 s total). Would a hybrid deterministic router + single-pass synthesis for high-confidence intents (weather, outages, NWS alerts, CISA, quakes) cut median latency in half without hurting generality?
2. **Memory & speed trade-off for Whisper on 8 GB x86_64:** `ggml-small.en` uses ~794 MB RSS and runs at ~0.92x real-time on CPU. Is `base.en` (or quantized `small.en-q5_1`) a better long-term fit once wake-word detection and local TTS share the same 8 GB host?
3. **Cloud escalation boundary:** When ChatGPT Plan sign-in is enabled, what concrete heuristics (beyond character/word count and explicit user keywords) best distinguish "local Qwen can answer this cleanly" from "escalate to frontier model", while keeping local/home data private?
4. **Resilience of public dispatch & outage feeds:** Are there cleaner architectural patterns (e.g., standardized incident schema, circuit-breaker health scoring, background polling vs. on-demand fetch) you recommend before adding persistent history and proactive alerts?
5. **Wake-word + TTS architecture on constrained hardware:** For a future hands-free loop on an 8 GB Intel desktop, would you keep wake-word + STT + TTS as separate tiny loopback daemons or consolidate them into a single audio worker to manage mic contention and barge-in?
6. **Multi-hop investigation:** How should a local-first system handle open-ended questions that need several dependent lookups (news first, then flights near the place the news names) without handing the small model the full tool list?
7. **Build vs. reuse:** Which parts of this design would you replace with existing open-source components, and which are worth keeping custom?
