// HTTPS relay that exposes one loopback OpenAI-compatible model server to selected LAN clients.
// Listens on one configured address only, accepts only configured source addresses, requires a bearer token,
// and forwards only GET /v1/models and POST /v1/chat/completions for one model to loopback Qwen.
import https from "node:https";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const dir = process.env.RELAY_DIR || path.dirname(new URL(import.meta.url).pathname);
const cfg = JSON.parse(fs.readFileSync(path.join(dir, "relay.json"), "utf8"));
const token = fs.readFileSync(path.join(dir, tokenFile), "utf8").trim();
if (token.length < 32) throw new Error("token too short");
const tokenHash = crypto.createHash("sha256").update(token).digest();
const allowIps = Array.isArray(cfg.allow_ips) ? cfg.allow_ips : cfg.allow_ip ? [cfg.allow_ip] : [];
if (!cfg.bind || !cfg.port || !cfg.model || !allowIps.length) {
  throw new Error("relay.json needs bind, port, model, and allow_ips (see relay.example.json)");
}
const allowed = new Set(allowIps.flatMap((ip) => [ip, "::ffff:" + ip]));
const upstreamHost = cfg.upstream_host || "127.0.0.1";
if (upstreamHost !== "127.0.0.1" && upstreamHost !== "::1" && upstreamHost !== "localhost") {
  throw new Error("upstream_host must be loopback");
}
const upstreamPort = cfg.upstream_port || 8081;
const keyFile = cfg.key_file || "relay.key";
const certFile = cfg.cert_file || "relay.crt";
const tokenFile = cfg.token_file || "token";
const model = cfg.model;
const maxBody = 2 * 1024 * 1024;
let active = 0;
const maxActive = 4;

function log(msg) {
  process.stdout.write(new Date().toISOString() + " " + msg + "\n");
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
}

function tokenOk(header) {
  if (typeof header !== "string" || !header.toLowerCase().startsWith("bearer ")) return false;
  const given = crypto.createHash("sha256").update(header.slice(7).trim()).digest();
  return crypto.timingSafeEqual(given, tokenHash);
}

function forward(req, res, body, peer) {
  const headers = { host: upstreamHost + ":" + upstreamPort, accept: req.headers.accept || "*/*" };
  if (body) {
    headers["content-type"] = "application/json";
    headers["content-length"] = Buffer.byteLength(body);
  }
  active += 1;
  const started = Date.now();
  const up = http.request(
    { host: upstreamHost, port: upstreamPort, method: req.method, path: req.url, headers },
    (ur) => {
      const out = { "content-type": ur.headers["content-type"] || "application/json", "cache-control": "no-store" };
      res.writeHead(ur.statusCode || 502, out);
      ur.pipe(res);
      ur.on("end", () => log(peer + " " + req.method + " " + req.url + " -> " + ur.statusCode + " " + (Date.now() - started) + "ms"));
    },
  );
  up.setTimeout(300000, () => up.destroy(new Error("upstream timeout")));
  up.on("error", () => {
    if (!res.headersSent) send(res, 502, { error: "local model unavailable" });
    else res.destroy();
  });
  res.on("close", () => {
    active -= 1;
    if (!up.destroyed) up.destroy();
  });
  if (body) up.write(body);
  up.end();
}

const server = https.createServer(
  {
    key: fs.readFileSync(path.join(dir, keyFile)),
    cert: fs.readFileSync(path.join(dir, certFile)),
    minVersion: "TLSv1.2",
  },
  (req, res) => {
    const peer = req.socket.remoteAddress || "";
    if (!allowed.has(peer)) {
      log("refused source " + peer);
      send(res, 403, { error: "forbidden" });
      req.resume();
      return;
    }
    if (req.headers.origin) {
      send(res, 403, { error: "browser requests are not accepted" });
      req.resume();
      return;
    }
    if (!tokenOk(req.headers.authorization)) {
      log("refused token " + req.method + " " + req.url);
      send(res, 401, { error: "unauthorized" });
      req.resume();
      return;
    }
    const url = req.url || "";
    const isModels = req.method === "GET" && (url === "/v1/models" || url.startsWith("/v1/models?"));
    const isChat = req.method === "POST" && url === "/v1/chat/completions";
    if (!isModels && !isChat) {
      log("refused path " + req.method + " " + url);
      send(res, 404, { error: "not found" });
      req.resume();
      return;
    }
    if (active >= maxActive) {
      send(res, 503, { error: "busy" });
      req.resume();
      return;
    }
    if (isModels) {
      forward(req, res, null, peer);
      return;
    }
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBody) {
        send(res, 413, { error: "request too large" });
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        send(res, 400, { error: "invalid JSON" });
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        send(res, 400, { error: "invalid request" });
        return;
      }
      if (parsed.model !== undefined && parsed.model !== model) {
        log("refused model");
        send(res, 403, { error: "only model " + model + " is available through this relay" });
        return;
      }
      parsed.model = model;
      forward(req, res, JSON.stringify(parsed), peer);
    });
  },
);
server.headersTimeout = 30000;
server.requestTimeout = 600000;
server.on("tlsClientError", () => {});
server.listen(cfg.port, cfg.bind, () => log("relay listening on https://" + cfg.bind + ":" + cfg.port));
