import { createPublicKey, verify } from "node:crypto";

export interface Jwk {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

export interface JwtClaims {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  nonce?: string;
  sub?: string;
  email?: string;
  [key: string]: unknown;
}

function b64urlToBuffer(value: string): Buffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  return Buffer.from(padded, "base64");
}

export function decodeJwt(token: string): { header: Record<string, unknown>; claims: JwtClaims; signingInput: string; signature: Buffer } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("ID token is not a JWT");
  const header = JSON.parse(b64urlToBuffer(parts[0]).toString("utf8")) as Record<string, unknown>;
  const claims = JSON.parse(b64urlToBuffer(parts[1]).toString("utf8")) as JwtClaims;
  return {
    header,
    claims,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: b64urlToBuffer(parts[2]),
  };
}

export function verifyIdToken(options: {
  token: string;
  jwks: { keys: Jwk[] };
  issuer: string;
  audience: string;
  nonce: string;
  now?: number;
}): JwtClaims {
  const decoded = decodeJwt(options.token);
  if (decoded.header.alg !== "RS256") throw new Error("ID token alg must be RS256");
  const kid = typeof decoded.header.kid === "string" ? decoded.header.kid : undefined;
  const jwk = options.jwks.keys.find((key) => (kid ? key.kid === kid : true) && key.kty === "RSA");
  if (!jwk) throw new Error("no matching JWKS key for ID token");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const ok = verify("RSA-SHA256", Buffer.from(decoded.signingInput), key, decoded.signature);
  if (!ok) throw new Error("ID token signature is invalid");
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (decoded.claims.iss !== options.issuer) throw new Error("ID token issuer mismatch");
  const aud = decoded.claims.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(options.audience)) throw new Error("ID token audience mismatch");
  if (typeof decoded.claims.exp !== "number" || decoded.claims.exp <= now) {
    throw new Error("ID token is expired");
  }
  if (typeof decoded.claims.nbf === "number" && decoded.claims.nbf > now + 60) {
    throw new Error("ID token is not yet valid");
  }
  if (decoded.claims.nonce !== options.nonce) throw new Error("ID token nonce mismatch");
  if (!decoded.claims.sub) throw new Error("ID token missing sub");
  return decoded.claims;
}
