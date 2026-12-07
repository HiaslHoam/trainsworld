// Fork change (dev, 2026-12): a tourism boost for places the market rows rate by population alone.
// The rows (market-rows.json) weigh a place's attraction by people and income, so Salzburg ("Salzburg und
// Umgebung", 0.56M people) drew fewer trips from Munich than the Linz-Wels region (1.46M) although it is
// nearer and far more of a destination. Rather than edit the generated rows (every upstream sync would
// overwrite them), the boost is applied as the rows are read, for the wasm (`marketWorld`) and for the
// trip explorer's mirror (`setMarketRows`), so both see the same figures.
//
// A boosted place's attraction `a` and `ta` (the far pairs' weights) and every trip count it has in its own
// and the other places' near lists (places under the rule's `near_km`) are multiplied by its factor; its
// trips with itself are left alone. To add a place: its name as the registry's market places spell it.

/** place name (registry market places) -> factor on trips to and from it */
export const MARKET_BOOST: Readonly<Record<string, number>> = {
  "Salzburg und Umgebung": 2,
};

interface BoostRow {
  place?: number;
  a?: number;
  ta?: number;
  near?: [number, number][];
}

let boosted: Map<number, number> | null = null;
function boostByPlace(places: readonly { name: string }[]): Map<number, number> {
  if (boosted) return boosted;
  boosted = new Map();
  places.forEach((p, i) => {
    const f = MARKET_BOOST[p.name];
    if (f && f !== 1) boosted!.set(i, f);
  });
  return boosted;
}

/** `rows` ({zone id: row}) with the boosts applied, in place; the same rows again are left as they are. */
export function applyMarketBoost<T extends Record<string, BoostRow | undefined>>(rows: T, places: readonly { name: string }[]): T {
  const by = boostByPlace(places);
  if (!by.size || (rows as { __boosted?: boolean }).__boosted) return rows;
  for (const r of Object.values(rows)) {
    if (!r || r.place === undefined) continue;
    const own = by.get(r.place);
    if (own) {
      if (r.a) r.a *= own;
      if (r.ta) r.ta *= own;
    }
    if (r.near) r.near = r.near.map(([p, v]) => [p, p === r.place ? v : v * (own ?? 1) * (by.get(p) ?? 1)] as [number, number]);
  }
  Object.defineProperty(rows, "__boosted", { value: true, enumerable: false });
  return rows;
}
