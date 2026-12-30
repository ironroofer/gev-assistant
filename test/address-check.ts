// Independent check for dispatch output: look only at location fields.
export function dispatchLocations(text: string): string[] {
  const locations: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("- ") && line.endsWith("| unconfirmed dispatch call")) {
      const parts = line.split(" | ");
      if (parts[2] !== undefined) locations.push(parts[2]);
    }
    if (line.startsWith("DISPATCH_JSON ")) {
      const rows = JSON.parse(line.slice("DISPATCH_JSON ".length)) as Array<{ title?: string }>;
      for (const row of rows) {
        const title = row.title ?? "";
        const at = title.indexOf(" at ");
        if (at >= 0) locations.push(title.slice(at + 4));
      }
    }
  }
  return locations;
}

export function exactHouseNumbers(location: string): string[] {
  const found: string[] = [];
  const pattern = /(?<![A-Za-z0-9-])(\d+(?:[A-Za-z])?(?:-\d+)?)\s+(?=[A-Za-z]|\d+(?:st|nd|rd|th)\b)/gi;
  for (const match of location.matchAll(pattern)) {
    const token = match[1] ?? "";
    const index = match.index ?? 0;
    const before = location.slice(0, index);
    const after = location.slice(index + match[0].length);
    if (/^\d+$/.test(token) && /^(?:block|blk)\b/i.test(after) && Number(token) % 100 === 0) continue;
    const segment = before.split(/[/\\@&;,()]|\s+(?:at|and|near|between|btwn)\s+/i).pop() ?? "";
    const route = segment.trim().match(/(?:^|\s)(?:(.*?)\s+)?([A-Za-z.]+)$/);
    if (/^\d+[A-Za-z]?$/.test(token) && route) {
      const prefix = (route[2] ?? "").toUpperCase();
      const prior = (route[1] ?? "").trim().split(/\s+/).pop()?.toUpperCase() ?? "";
      const direct = /^(?:IH|I|US|U\.S\.?|SH|FM|RM|RR|TX|LOOP|LP|SPUR|INTERSTATE|RTE|RT|CR|PR|SL|SS|BELTWAY|EXIT|MM)$/;
      const ambiguous = /^(?:HWY|HIGHWAY|FWY|FREEWAY|ROUTE|RD|ROAD)$/;
      if (direct.test(prefix)) continue;
      if (ambiguous.test(prefix) && (!prior || /^(?:N|S|E|W|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST|STATE|COUNTY|CO|OLD|BUSINESS|BUS|ALT|US|TX|TEXAS|RANCH|FARM|PARK|PRIVATE|RURAL|OF|MARKET|INTERSTATE)$/.test(prior))) continue;
      if (prefix === "MARKET" && prior === "TO") continue;
      if (prefix === "MARKER" && prior === "MILE") continue;
    }
    if (/^\d+$/.test(token) && /^(?:FWY|FREEWAY|HWY|HIGHWAY)\b(?!\.?\s+\d)/i.test(after)) continue;
    found.push(token + " " + (after.split(/\s+/)[0] ?? ""));
  }
  return found;
}
