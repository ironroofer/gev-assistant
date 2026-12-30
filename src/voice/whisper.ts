import type { VoiceConfig } from "../types.ts";

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  durationSeconds: number;
  rms: number;
}

export interface TranscribeResult {
  text: string;
  silent: boolean;
  duration_s: number;
  elapsed_ms: number;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const NOISE_TOKENS =
  /^\s*(?:\[(?:blank_audio|silence|inaudible|music|applause|laughter|noise)\]|\((?:silence|inaudible|music|applause|laughter|noise|blank audio)\)|\.+|\s)*$/i;

export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function inspectWav(buf: Buffer): { ok: true; info: WavInfo } | { ok: false; error: string } {
  if (buf.length < 44) return { ok: false, error: "Audio clip is too short to be a WAV file." };
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return { ok: false, error: "Expected a RIFF/WAVE audio file." };
  }
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (bodyStart + size > buf.length && id !== "data") break;
    if (id === "fmt " && size >= 16) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (id === "data") {
      dataStart = bodyStart;
      dataSize = Math.min(size, buf.length - bodyStart);
      break;
    }
    offset = bodyStart + size + (size % 2);
  }
  if (audioFormat !== 1 || channels !== 1 || bitsPerSample !== 16 || sampleRate !== 16000) {
    return { ok: false, error: "Expected 16 kHz mono 16-bit PCM WAV audio." };
  }
  if (dataStart < 0 || dataSize < 2) {
    return { ok: false, error: "WAV file has no audio samples." };
  }
  const samples = Math.floor(dataSize / 2);
  const durationSeconds = samples / sampleRate;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = buf.readInt16LE(dataStart + i * 2) / 32768;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples);
  return { ok: true, info: { sampleRate, channels, bitsPerSample, durationSeconds, rms } };
}

export function cleanTranscript(raw: string): string {
  const trimmed = raw
    .replace(/\[(?:BLANK_AUDIO|SILENCE|INAUDIBLE|MUSIC)\]/gi, " ")
    .replace(/((?:silence|inaudible|music|blank audio))/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!trimmed || NOISE_TOKENS.test(trimmed)) return "";
  return trimmed;
}

export async function whisperStatus(config: VoiceConfig): Promise<{
  enabled: boolean;
  ready: boolean;
  max_clip_seconds: number;
  reason?: string;
}> {
  if (!config.enabled) {
    return { enabled: false, ready: false, max_clip_seconds: config.max_clip_seconds, reason: "disabled" };
  }
  if (!isLoopbackUrl(config.whisper_url)) {
    return { enabled: true, ready: false, max_clip_seconds: config.max_clip_seconds, reason: "non-loopback whisper_url rejected" };
  }
  try {
    const res = await fetch(config.whisper_url.replace(/\/+$/, "") + "/", {
      signal: AbortSignal.timeout(1500),
    });
    return {
      enabled: true,
      ready: res.ok || res.status === 404,
      max_clip_seconds: config.max_clip_seconds,
    };
  } catch {
    return { enabled: true, ready: false, max_clip_seconds: config.max_clip_seconds, reason: "whisper server unreachable" };
  }
}

export async function transcribeWav(
  buf: Buffer,
  config: VoiceConfig,
): Promise<{ ok: true; result: TranscribeResult } | { ok: false; status: number; error: string }> {
  if (!config.enabled) return { ok: false, status: 503, error: "Voice transcription is disabled." };
  if (!isLoopbackUrl(config.whisper_url)) {
    return { ok: false, status: 500, error: "Whisper server must be bound to loopback." };
  }
  if (buf.length > config.max_bytes) {
    return { ok: false, status: 413, error: `Audio clip exceeds ${config.max_clip_seconds}s size limit.` };
  }
  const checked = inspectWav(buf);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  const { durationSeconds, rms } = checked.info;
  if (durationSeconds > config.max_clip_seconds + 0.5) {
    return { ok: false, status: 413, error: `Audio clip is longer than ${config.max_clip_seconds} seconds.` };
  }
  if (durationSeconds < 0.15 || rms < 0.004) {
    return {
      ok: true,
      result: { text: "", silent: true, duration_s: Number(durationSeconds.toFixed(2)), elapsed_ms: 0 },
    };
  }

  const started = Date.now();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buf)], { type: "audio/wav" }), "clip.wav");
  form.append("response_format", "json");
  if (config.prompt) form.append("prompt", config.prompt);

  try {
    const res = await fetch(config.whisper_url.replace(/\/+$/, "") + "/inference", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(config.timeout_ms),
    });
    if (!res.ok) {
      return { ok: false, status: 502, error: `Whisper server error (${res.status}).` };
    }
    const data = (await res.json()) as { text?: string };
    const text = cleanTranscript(typeof data.text === "string" ? data.text : "");
    return {
      ok: true,
      result: {
        text,
        silent: !text,
        duration_s: Number(durationSeconds.toFixed(2)),
        elapsed_ms: Date.now() - started,
      },
    };
  } catch (error) {
    return {
      ok: false,
      status: 503,
      error: error instanceof Error ? `Whisper unavailable: ${error.message}` : "Whisper unavailable.",
    };
  }
}
