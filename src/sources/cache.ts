interface Entry {
  expiresAt: number;
  value: unknown;
}

const store = new Map<string, Entry>();

export function cached<T>(key: string): T | undefined {
  const hit = store.get(key);
  if (!hit || hit.expiresAt <= Date.now()) return undefined;
  return hit.value as T;
}

export function remember(key: string, value: unknown, ttlMs: number): void {
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function clearSourceCache(): void {
  store.clear();
}

export const SOURCE_UA = "gev-assistant/0.1 (personal home assistant; read-only)";
