const PLACE_GROUPS: Array<{ names: string[] }> = [
  { names: ["santiago de cuba", "bay of pigs", "guantanamo", "havana", "cubans", "cuban", "cuba"] },
  { names: ["sarasota", "tampa"] },
  { names: ["ukraine", "ukrainian", "kyiv", "kiev"] },
  { names: ["philippines", "manila"] },
  { names: ["san antonio"] },
  { names: ["houston"] },
  { names: ["miami"] },
  { names: ["florida"] },
  { names: ["washington"] },
  { names: ["rhode island"] },
  { names: ["alaska"] },
  { names: ["kansas"] },
  { names: ["wisconsin"] },
  { names: ["minnesota"] },
  { names: ["michigan"] },
  { names: ["new york"] },
  { names: ["france"] },
  { names: ["mexico"] },
  { names: ["beijing", "china"] },
  { names: ["caracas", "venezuela"] },
  { names: ["palestine", "gaza"] },
  { names: ["california"] },
  { names: ["oregon"] },
  { names: ["hancock county", "maine"] },
  { names: ["essex county", "massachusetts"] },
  { names: ["united states of america", "united states"] },
  { names: ["delhi"] },
  { names: ["guyana"] },
  { names: ["chile"] },
];

const CITIES = new Set([
  "havana",
  "santiago de cuba",
  "bay of pigs",
  "guantanamo",
  "tampa",
  "sarasota",
  "kyiv",
  "kiev",
  "manila",
  "san antonio",
  "houston",
  "miami",
  "new york",
  "beijing",
  "caracas",
  "delhi",
]);

const PARENT: Record<string, string> = {
  havana: "cuba",
  cuban: "cuba",
  cubans: "cuba",
  "bay of pigs": "cuba",
  guantanamo: "cuba",
  "santiago de cuba": "cuba",
  manila: "philippines",
  tampa: "florida",
  sarasota: "florida",
  florida: "united states",
  "san antonio": "united states",
  houston: "united states",
  miami: "florida",
  washington: "united states",
  "rhode island": "united states",
  alaska: "united states",
  kansas: "united states",
  wisconsin: "united states",
  minnesota: "united states",
  michigan: "united states",
  "new york": "united states",
  california: "united states",
  maine: "united states",
  "hancock county": "maine",
  massachusetts: "united states",
  "essex county": "massachusetts",
  beijing: "china",
  caracas: "venezuela",
  kyiv: "ukraine",
  kiev: "ukraine",
  ukrainian: "ukraine",
  "united states of america": "united states",
};

function mentions(text: string): string[] {
  const hay = text.toLowerCase();
  const hits: Array<{ name: string; at: number; len: number }> = [];
  for (const group of PLACE_GROUPS) {
    for (const name of group.names) {
      let from = 0;
      while (from < hay.length) {
        const at = hay.indexOf(name, from);
        if (at < 0) break;
        hits.push({ name, at, len: name.length });
        from = at + name.length;
      }
    }
  }
  hits.sort((left, right) => left.at - right.at || right.len - left.len);
  const found: string[] = [];
  for (const hit of hits) {
    if (!found.includes(hit.name)) found.push(hit.name);
  }
  return found;
}

function related(left: string, right: string): boolean {
  if (left === right || left.includes(right) || right.includes(left)) return true;
  const leftParent = PARENT[left] ?? left;
  const rightParent = PARENT[right] ?? right;
  return leftParent === right || rightParent === left || leftParent === rightParent;
}

function matchesPlace(name: string, place: string, located: string[]): boolean {
  const geo = place.toLowerCase();
  if (geo.includes(name) || related(name, geo)) return true;
  return located.some((geoName) => related(name, geoName));
}

export function locationConflicts(title: string, query: string, place: string | undefined): boolean {
  if (!place) return false;
  const located = mentions(place);
  const titleNames = mentions(title);
  const queryNames = mentions(query);
  const titleCities = titleNames.filter((name) => CITIES.has(name));
  if (titleCities.length && !titleCities.some((name) => matchesPlace(name, place, located))) return true;
  if (titleNames.length && !titleNames.some((name) => matchesPlace(name, place, located))) return true;
  if (queryNames.length && !queryNames.some((name) => matchesPlace(name, place, located))) return true;
  return false;
}
