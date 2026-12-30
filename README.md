# gev-assistant

A small self-hosted assistant for one home user. It sits beside an unmodified [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) install and routes each request to the cheapest handler that can answer it well.

This is a self-hosted LAN service. It is not meant to be deployed to the public internet.

God's Eye View is an upstream project by Bilawal Sidhu, published at https://github.com/bilawalsidhu/gods-eye-view under the MIT license. This repository does not include GEV source, apart from the short match strings the Fahrenheit wrapper looks for. No license is granted for this repository's own code here.

## What it does

- Typed HTTP API: send text plus a conversation id, get a complete or streamed answer and metadata (route, model, reason, tools, elapsed time, cloud cost).
- Routing tiers:
  - **deterministic** — time, status, help; no model call
  - **local** — Qwen via llama.cpp, with tools
  - **complex** — configurable target (`chatgpt`, `grok`, `third`, or `local`)
  - **second_opinion** — configurable target, default ChatGPT plan usage
- Cloud adapters stay off until you enable them. Disabled or unreachable cloud models fall back to local, and the metadata says so.
- ChatGPT Plus is used through [Sign in with ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source), not an API key.
- Private requests and private tool results never go to a cloud adapter unless `privacy.allow_private_cloud` is true.
- God's Eye View stays unmodified. This service talks to its MCP stdio server.
- Optional push-to-talk: the console records a short clip, converts it to 16 kHz mono WAV, and POST /v1/transcribe sends it to a loopback whisper.cpp server. Audio is not written to disk.
- Optional serve-time Fahrenheit wrapper for the GEV display, without editing the GEV checkout.
- Optional HTTPS relay so a model server on another LAN machine can be reached with a pinned certificate, a bearer token, and a source-address allowlist.

## Requirements

- macOS on the machine that will run this service
- Node.js 22 or newer (`node --experimental-transform-types` is required)
- God's Eye View v0.4.0 running on the LAN, with its MCP server available
- llama.cpp server in router mode at `http://127.0.0.1:8081` with model id `qwen4-ud-iq2xxs`

No Docker, database server, extra models, or embeddings.

## Install on macOS

```sh
git clone https://github.com/ironroofer/gev-assistant.git ~/gev-assistant
cd ~/gev-assistant
cp config.example.json config.json
```

Edit `config.json`:

- `gev.checkout` — absolute path to the God's Eye View checkout
- `gev.api_base` — GEV HTTP base, for example `http://gev-host.local:4173`
- `models.local.base_url` — llama.cpp OpenAI-compatible base, usually `http://127.0.0.1:8081/v1`

Start it:

```sh
npm start
```

Open `http://127.0.0.1:8787/` on the same machine.

The default bind address is `127.0.0.1`. To listen on another address, set `bind` and put every hostname or IP that clients will use in `allowed_hosts`. A non-loopback bind also requires `GEV_ASSISTANT_ACCESS_TOKEN` in the environment. The chat page can take `?token=...` once and keep it in local storage.

## Configuration

`config.json` is the only config file. Secrets never belong in it.

| Setting | Purpose |
| --- | --- |
| `bind`, `port` | Listen address. Default `127.0.0.1:8787`. |
| `allowed_hosts` | Host and Origin allowlist. |
| `data_dir` | Host id, ChatGPT credentials, spend ledger. Default `~/.config/gev-assistant`. |
| `gev.checkout`, `gev.api_base` | Unmodified GEV location and API base. |
| `routing.complex_target` | `chatgpt`, `grok`, `third`, or `local`. |
| `routing.second_opinion_target` | Same choices. Default `chatgpt`. |
| `privacy.allow_private_cloud` | Must be explicitly true before private content can reach a cloud adapter. Default false. |
| `home.label`, `home.latitude`, `home.longitude`, `home.radius_miles` | Private home centre for the local dispatch radius. The example uses `HOME_PLACEHOLDER` and null coordinates. Set the real centre only in the local `config.json`. Do not commit it. Default radius is 20 miles. |
| `alerts.nws_state_area`, `alerts.nws_state_label` | NWS state or area code and label for the default alert scope. Example: `TX` / `Texas`. |
| `alerts.nws_local_zones`, `alerts.nws_local_label` | NWS zone or county codes used when `scope=local`. The example uses neutral placeholders `XXC001`, `XXC002`. Empty means local scope is not configured. |
| `voice.*` | Push-to-talk transcription. Disabled by default. `whisper_url` must be loopback. |
| `tools.allowlist` | Only these tools are offered to models. |
| `tools.private_tools` | Tool results marked private. |
| `models.local.thinking` | How llama.cpp is told to think or not. Default sends both `chat_template_kwargs.enable_thinking` and `reasoning_effort`. |
| `models.grok` / `models.third` | Disabled OpenAI-compatible cloud adapters. Need `enabled: true` **and** the named environment key. Monthly spend cap fails closed. |
| `models.chatgpt` | ChatGPT plan adapter. Disabled until you set `enabled: true` **and** complete sign-in. |

Environment variables:

- `GEV_ASSISTANT_ACCESS_TOKEN` — required for any non-loopback bind
- `XAI_API_KEY` — Grok, only if that adapter is enabled
- `THIRD_MODEL_API_KEY` — optional paid third model, only if that adapter is enabled
- `GEV_ASSISTANT_CONFIG` — alternate config path

Message contents are not logged unless `log_contents` is true. Tokens and keys are never logged.

## ChatGPT plan sign-in

This follows OpenAI's documented open-source Sign in with ChatGPT flow: loopback callback, persisted host id, public Responses API, `store: false`, `stream: true`.

```sh
npm run chatgpt:sign-in
npm run chatgpt:status
npm run chatgpt:sign-out
```

Sign-in opens a browser on the host. Complete it yourself. Then set `models.chatgpt.enabled` to `true` and restart.

The preferred model is `gpt-6.3-astra`. If the signed-in account's live model list does not offer that slug, the adapter reports the available choices and does not substitute another model.

Plan usage has no per-token bill. The service counts requests. A plan-limit error is shown clearly, then the request falls back to the local model. It never falls back to a paid API key.

Credentials are stored under `data_dir` with owner-only permissions. This service does not read another app's stored ChatGPT or Codex credentials.

## HTTP API

`POST /v1/ask`

```json
{
  "conversation_id": "kitchen",
  "text": "what time is it?",
  "stream": false,
  "route": "auto",
  "speech": false,
  "private": false
}
```

`route` may be `auto`, `deterministic`, `local`, `complex`, or `second_opinion`.

`speech: true` asks for a short plain spoken-style answer.

`POST /v1/transcribe` accepts a 16 kHz mono 16-bit PCM WAV body and returns `{ text, silent, duration_s, elapsed_ms }`. It is available when `voice.enabled` is true. `voice.whisper_url` must be a loopback URL. Clips are limited by `voice.max_clip_seconds` and `voice.max_bytes`. Silent clips return an empty transcript without calling Whisper. `voice.prompt` is an optional recognition bias. The console page at `/console` has the push-to-talk button.

The response includes `text` and `metadata`: `route`, `intended_route`, `model`, `adapter`, `reason`, `tools_used`, `elapsed_ms`, `cloud_cost`, `thinking`, `fallback`, `gev_available`.

Set `"stream": true` for server-sent events.

`GET /health` and `GET /v1/status` are also available.

## Tools

The service starts GEV as:

```sh
node /path/to/gods-eye-view/server/mcp/stdio.js --api-base http://gev-host.local:4173
```

GEV v0.4.0 speaks newline-delimited JSON-RPC on stdio. `tools/list` returns 30 tools. Several of those, including `show_in_gods_eye_view` and `panel_request`, advertise `readOnlyHint: true`, so this service ignores that hint and uses the explicit allowlist.

Add your own tools as modules in `tools/modules`. Each module exports a default object with `name`, `description`, `inputSchema`, optional `private`, and `handler(args)`. The tool name must also appear in `tools.allowlist`.

Tool rounds, result size, and time are bounded. Tool results are wrapped as untrusted data. If GEV is down, the assistant still answers and says the data is unavailable.

## Smoke test on the real host

With llama.cpp and GEV running, and `config.json` pointing at them:

```sh
npm run smoke
```

The command checks the local model, a real GEV `get_earthquakes` call, and an end-to-end local answer, and prints latency for each step.

## Test a new GEV release before switching

Keep the current checkout in place. Clone the candidate beside it:

```sh
git clone --branch v0.4.1 https://github.com/bilawalsidhu/gods-eye-view.git ~/gods-eye-view-next
cd ~/gods-eye-view-next
npm ci
npm run dev
```

Point a copy of the config at the new checkout and API base, then run:

```sh
GEV_ASSISTANT_CONFIG=./config.next.json npm run smoke
```

Confirm MCP still speaks newline-delimited JSON-RPC, that the tools you allowlist still exist, and that a live query returns data. Only then change `config.json` to the new paths. Do not patch GEV.

## launchd example

This plist is an example only. It is not installed automatically.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>local.gev-assistant</string>
  <key>WorkingDirectory</key>
  <string>/Users/you/gev-assistant</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>--experimental-transform-types</string>
    <string>src/cli.ts</string>
    <string>serve</string>
    <string>--config</string>
    <string>/Users/you/gev-assistant/config.json</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/gev-assistant.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/gev-assistant.err</string>
</dict>
</plist>
```

If you later bind beyond loopback, add `GEV_ASSISTANT_ACCESS_TOKEN` to `EnvironmentVariables`. Do not put API keys in the plist if you can avoid it; prefer a launchd environment file with owner-only permissions.

Load it yourself only after you have reviewed the paths:

```sh
cp local.gev-assistant.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/local.gev-assistant.plist
```

## Local dispatch, weather, and alert history

Local public-safety lookup covers a configurable radius around the private home centre, using the Houston, Dallas, Austin, and San Antonio feeds as public examples. Only dispatch rows that publish coordinates can be checked against the home radius. World news, military, outage, and weather coverage is wider than this dispatch layer.

Set `home.latitude` and `home.longitude` at install in the local config. Cloud models receive a distance or area label only. Home coordinates are not sent unless that destination is explicitly allowed to receive private content. The radius filter runs locally.

Calls are unconfirmed dispatch calls, not confirmed crimes. A location published as Restricted stays Restricted. House numbers are reduced to block level. Road and block text is not geocoded, so dispatch calls are not pinned. Do not look up people or link a call to a resident. The service keeps only a short in-memory cache, no longer than each source's poll interval. This is not an emergency alert service.

If an area has no feed, or a city does not publish that call type, the answer says it is not covered. An empty or uncovered result is not a report that nothing is happening.

Broadcastify, OpenMHz, and CrimeRadar are not used.

Poll floors: Houston 5 minutes, Dallas 2 minutes, Austin 5 minutes, San Antonio 5 minutes, NWS 1 minute, FEMA IPAWS archive 15 minutes. A changed page format disables that adapter until the service restarts.

### Coverage by city

| City or area | What is covered | What is not covered |
| --- | --- | --- |
| Home radius | Coordinate-bearing rows from the configured metro feeds that fall inside the configured radius. | Rows without coordinates are not radius-filtered. Ask for a covered metro by name to see those. |
| Houston | HFD/HPD active incidents, shown at block or road level. | The city listing is partial and omits confidential incidents. No coordinates. |
| Dallas | Police active calls where a unit is on scene, merged by incident number. | Dallas fire and EMS. The feed has no coordinates. Refresh can be delayed. |
| Austin | Active fire incidents and active traffic incidents. | Medical calls. No live general police-call feed. Traffic rows can include Austin PD traffic incidents only. |
| San Antonio | Active fire incidents and recent police calls for service. | EMS is a separate page and is not included. |
| Anywhere else | None. | Reported as not covered. |

### Source results

Checked 29 Dec 2026. No paid keys.

| Source | Coverage | Delay | Key | Licence or terms | Live check | Remaining gap |
| --- | --- | --- | --- | --- | --- | --- |
| Houston HFD/HPD, `cohweb.houstontx.gov/activeincidents/` | Houston fire, police, EMS incidents | Page says every 5 minutes | None | Page disclaimer: partial listing, confidential incidents omitted. `cohweb` has no robots.txt. | Live. House numbers were reduced to block level. | Not a complete incident list. No coordinates. |
| Dallas police active calls, `9fxf-t2tr` | Dallas police calls with a unit on scene | About every 2 minutes; city warns of intermittent delays | None | Open Data Commons Attribution. robots.txt allows the API and asks for crawl-delay 1. | Live. 39 unit rows merged to fewer incidents. Refresh header was current. | No fire feed. No coordinates. Stale if last modified is older than 10 minutes. |
| Austin fire `wpu4-x69d` and traffic `dx9v-zd7x` | Active Austin/Travis fire and traffic | Every 5 minutes | None | City of Austin open data terms: datasets are public domain unless metadata says otherwise. robots.txt allows the API. | Live ACTIVE rows. Archived rows are ignored. | No medical calls. No live general police-call feed. The monthly APD CAD datasets are not live. |
| San Antonio fire | Active SAFD fire incidents | Page does not state an interval; polled no faster than 5 minutes | None | Public city page. `webapp3` robots.txt returned 404. | The requested URL `activefire/Fire.aspx` returned HTTP 500. The current page `activefireupdated/Fire.aspx` returned live rows. | EMS page is not included. Addresses are coarsened to block. Map links are not followed. |
| San Antonio police, `policecalls/Calls.aspx` | Non-dispositioned SAPD calls, hundred block | Page timestamp; polled no faster than 5 minutes | None | Page says these are calls for service, not crime reports, and only calls with a unit on scene. | Live, including later list pages. | Not a full historical call list. |
| NWS `api.weather.gov/alerts/active` | Default: configured state (`alerts.nws_state_area`); optional: configured local zones (`alerts.nws_local_zones`) | Polled no faster than 1 minute | None | NWS API docs require a User-Agent and say the data is open. `api.weather.gov/robots.txt` disallows crawling; only the documented alerts endpoint is used. | Live. | An empty result is not proof of no hazard. |
| FEMA IPAWS archive `IpawsArchivedAlerts` v1 | History only, Texas rows from the newest window | Published with a 24-hour delay | None | OpenFEMA terms. Cite the endpoint and retrieval time. Not endorsed by FEMA. robots.txt asks for crawl-delay 60 and does not disallow the API path. | Live. Newest sampled alert was about a day old. | Not live. The live IPAWS feed was not requested. |
| ORNL ODIN county outages | US participating utilities | Official snapshot can lag | None | Portal open licence with attribution; dataset licence undeclared | Live, but newest start seen was 8 Dec 2026, so labeled stale | Not current coverage by itself |
| MassOutage | Unofficial US outage aggregate | Terms say poll live endpoints no more than every 5 minutes | None | Display credit required. Not for emergencies. | Live | Unofficial. County pins use Census centroids and are approximate |
| IODA | Country internet events | Near real time; raw alerts can be retracted | None | Georgia Tech, all rights reserved | Live | Not proof of a cyber attack |
| CISA advisories and KEV | US cyber notices | Advisory feed; KEV catalog date | None | US government notices; third-party rights may apply | KEV live. CISA RSS returned 403 from this environment | Usually no map location |
| Cloudflare Radar | Optional outage annotations | Depends on token | Token required | CC BY-NC 4.0 | Off. No account created | Stays off without a token |
| GEV news feed | Current GEV window | Feed delay | None | GEV source terms | Live | No topic search. GDELT places can be wrong |

County points for outage pins are in `data/county-centroids.json`, derived from the U.S. Census Bureau 2024 Gazetteer county file (FIPS code to internal-point latitude and longitude).

## Fahrenheit wrapper

`integrations/gev-fahrenheit.config.mjs` is a Vite config wrapper. Start the GEV dev server with it instead of the checkout's own config, and set `GEV_FAHRENHEIT_CHECKOUT` to the GEV checkout path. It converts user-visible Celsius displays to Fahrenheit as the modules are served. The checkout is not edited. If an upstream snippet no longer matches, that display stays in Celsius and a warning is logged.

## Relay

`relay/relay.mjs` is a small HTTPS reverse proxy for one loopback OpenAI-compatible model server. Copy `relay/relay.example.json` to `relay.json` beside it, or set `RELAY_DIR`. Put the TLS key, certificate, and bearer token in that directory (owner-only permissions). The example addresses are documentation addresses (TEST-NET-1), not real hosts.

The relay listens on `bind:port`, accepts only `allow_ips`, rejects browser `Origin` requests, requires `Authorization: Bearer <token>`, and forwards only `GET /v1/models` and `POST /v1/chat/completions` for the configured `model`. The client pins the relay certificate (`models.local.pinned_cert_file`) and reads the token from `models.local.token_file`.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tests

```sh
npm test
```

Offline tests use local fakes. Live-network tests are skipped unless `GEV_LIVE_TESTS=1`. The real-GEV test also needs `GEV_TEST_CHECKOUT` pointing at a GEV checkout, with GEV running.

Automated tests cover routing, forced routes, fallback, disabled cloud adapters, the spend cap, the privacy rule, the tool allowlist and limits, GEV being down, auth rules, and the ChatGPT plan adapter against a fake OAuth and Responses server.

## Uninstall

```sh
launchctl unload ~/Library/LaunchAgents/local.gev-assistant.plist
rm ~/Library/LaunchAgents/local.gev-assistant.plist
npm run chatgpt:sign-out
rm -rf ~/.config/gev-assistant
rm -rf ~/gev-assistant
```

Sign-out revokes the ChatGPT refresh token when the network allows it. You can also disconnect the app in ChatGPT Settings.

## What to verify on the real host

- llama.cpp accepts the configured thinking fields for `qwen4-ud-iq2xxs`
- `npm run smoke` latencies with the real local model and real GEV
- ChatGPT sign-in, model list, `gpt-6.3-astra` availability, a plan-usage answer, refresh, and sign-out
- LAN bind, Host/Origin allowlist, and access token from an iPhone on the same network
