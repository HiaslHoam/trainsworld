// Fork change (dev, 2026-12): government subsidies for rural connections.
// The game looks at what is built and offers a subsidy for a connection a region wants but fares alone would
// not pay for (a commuter line into the hills, a branch to a market town). The player takes it or turns it
// down. Taking it pays a grant now toward the build; if the connection (a running line with a built stop at
// the place and one in the hub city, on one line or through changes) is not there by the deadline, the fine is taken. Once it is, a bonus
// is paid each game day per boarding at the place's stations, for ten years.
//
// The page works the offers out and posts each move to the clock worker (`postSubsidy`), which keeps the
// records in the save header (`subsidies`) and moves the cash. Not offered in a sandbox or a co-op game.
// No list of places: the offers are worked out from the OpenStreetMap place lists the game loads for the map anyway
// (game/placeList.ts, towns with their populations). A hub is a city of 100 000 or more near what the player has built; its
// spokes are the towns of 5 000 or more, 15 to 100 km from it, the best few by size over distance, none within 25 km of one
// already chosen (so a cluster of towns is one offer). The offer's id names both places, so records need no list either.

import { computed, effect, signal } from "@preact/signals";
import { mainDemandByDay } from "./demand";
import { AVERAGE_DAY } from "./days";
import { coopRole } from "./coop";
import { moneyState } from "./money";
import { stationsById, world } from "./world";
import { loadPlacesNear, places, type Place } from "./placeList";
import { gameStamp, postSubsidy } from "../workers/clockClient";
import type { SubsidyRec } from "../workers/saveFile";
import type { WorldView } from "./types";

export interface SubsidyDef {
  id: string;
  /** the place wanted connected, as the card names it */
  name: string;
  /** the city it must be joined to */
  hubName: string;
  place: [number, number];
  hub: [number, number];
  /** a stop within this many km of `place` counts as at it */
  placeKm: number;
  /** the same for the hub (absent: `HUB_KM`; a town that is a hub in its own right, a link in a chain, has a smaller one) */
  hubKm?: number;
}

/** The line the map draws while the pointer is on an offer: from the end the player built at to the end to go to */
export const subsidyHint = signal<{ from: [number, number]; to: [number, number] } | null>(null);

/** The places the first builds of this fork listed by hand (Bavaria from Munich, Luxembourg's neighbours); only so their saved
 * records keep their cards. New offers come from `subsidyDefs`. */
const MUC: [number, number] = [11.5755, 48.1372], LUX: [number, number] = [6.1296, 49.6116];
const LEGACY: Record<string, SubsidyDef> = Object.fromEntries(([
  ["bayrischzell", "Bayrischzell", [11.9794, 47.6757], "Munich", MUC, 3], ["wasserburg", "Wasserburg am Inn", [12.2313, 48.0614], "Munich", MUC, 3],
  ["lenggries", "Lenggries", [11.5703, 47.6806], "Munich", MUC, 3], ["oberammergau", "Oberammergau", [11.0617, 47.5961], "Munich", MUC, 3],
  ["fuessen", "Füssen", [10.7012, 47.5702], "Munich", MUC, 3], ["landsberg", "Landsberg am Lech", [10.8714, 48.0486], "Munich", MUC, 3],
  ["muehldorf", "Mühldorf am Inn", [12.5237, 48.2457], "Munich", MUC, 3], ["mittenwald", "Mittenwald", [11.2623, 47.4426], "Munich", MUC, 3],
  ["arlon", "Arlon", [5.8167, 49.6833], "Luxembourg", LUX, 3], ["diekirch", "Diekirch", [6.1594, 49.8683], "Luxembourg", LUX, 3],
  ["thionville", "Thionville", [6.1581, 49.3579], "Luxembourg", LUX, 3], ["metz", "Metz", [6.1757, 49.1193], "Luxembourg", LUX, 3],
  ["trier", "Trier", [6.6371, 49.7596], "Luxembourg", LUX, 3], ["wittlich", "Wittlich", [6.8929, 49.9871], "Luxembourg", LUX, 6],
  ["cochem", "Cochem", [7.1665, 50.1461], "Luxembourg", LUX, 3], ["koblenz", "Koblenz", [7.589, 50.3569], "Luxembourg", LUX, 3],
  ["saarbruecken", "Saarbrücken", [6.9969, 49.2402], "Luxembourg", LUX, 3],
] as [string, string, [number, number], string, [number, number], number][]).map(([id, name, place, hubName, hub, placeKm]) => [id, { id, name, hubName, place, hub, placeKm }]));

const POP_HUB = 100_000, POP_SPOKE = 5_000;
/** a spoke lies this far from its hub (km): not part of its metro, and a line is worth a grant */
const SPOKE_MIN_KM = 15, SPOKE_MAX_KM = 100;
/** a spoke at most this near an already chosen one is skipped; this many spokes a hub */
const SPOKE_CLEAR_KM = 25, SPOKES_PER_HUB = 6;
/** round a town the player has reached: the next towns on are this far, and this many */
const CHAIN_MIN_KM = 10, CHAIN_MAX_KM = 60, CHAIN_SPOKES = 3;
/** place lists load this far round what the player built (to find hubs), and round each hub (to find its spokes) */
const LOAD_BUILT_KM = 60, LOAD_HUB_KM = 100;

/** OpenStreetMap's population, or a city's 100 000 where it gives none */
const popOf = (p: Place) => p.pop || (p.kind === "city" ? POP_HUB : 0);
const placePt = (p: Place): [number, number] => [p.lng, p.lat];
/** how far from a place's centre a stop still counts as at it: wider for a bigger town, whose station may sit out from the centre */
const placeKmOf = (pop: number) => Math.min(8, Math.max(3, 1.2 * Math.sqrt(pop / 1000)));

/** The offer's id carries both places, so a record (or a decline) in a save needs no list to find them again. */
const clean = (s: string) => s.replace(/\|/g, " ");
const hubKmOf = (hub: Place) => (popOf(hub) >= POP_HUB ? HUB_KM : placeKmOf(popOf(hub)));
const idOf = (hub: Place, spoke: Place) => ["g", clean(hub.name), hub.lng.toFixed(4), hub.lat.toFixed(4), clean(spoke.name), spoke.lng.toFixed(4), spoke.lat.toFixed(4), placeKmOf(popOf(spoke)).toFixed(1), hubKmOf(hub).toFixed(1)].join("|");
function defOf(id: string): SubsidyDef | undefined {
  if (LEGACY[id]) return LEGACY[id];
  const f = id.split("|");
  if ((f.length !== 8 && f.length !== 9) || f[0] !== "g") return undefined;
  const n = f.slice(2).map(Number);
  if ([n[0], n[1], n[3], n[4], n[5]].some((v) => !Number.isFinite(v))) return undefined;
  return { id, name: f[4], hubName: f[1], place: [n[3], n[4]], hub: [n[0], n[1]], placeKm: n[5], ...(Number.isFinite(n[6]) ? { hubKm: n[6] } : {}) };
}

/** The cities and towns of the lists loaded so far, once each (a place on two zones' footprints is listed twice) */
const towns = computed<Place[]>(() => {
  const seen = new Map<string, Place>();
  for (const list of places.value.values()) for (const p of list) {
    if ((p.kind !== "city" && p.kind !== "town") || popOf(p) < POP_SPOKE) continue;
    seen.set(`${p.name}@${p.lng.toFixed(2)},${p.lat.toFixed(2)}`, p);
  }
  return [...seen.values()];
});

/** The places the player has built at, to 0.1 degree (about 8 km), as "lng,lat;lng,lat" so a computed on it only moves
 * when a station is built in a new spot */
const builtSpots = computed(() => {
  const w = world.value;
  if (!w) return "";
  const s = new Set<string>();
  for (const st of w.save.stations) if (st.built) s.add(`${st.lng.toFixed(1)},${st.lat.toFixed(1)}`);
  return [...s].sort().join(";");
});
const spotList = computed<[number, number][]>(() => (builtSpots.value ? builtSpots.value.split(";").map((x) => x.split(",").map(Number) as [number, number]) : []));

/** The cities of 100 000 or more within reach (LOAD_HUB_KM) of something built */
const hubs = computed<Place[]>(() => towns.value.filter((p) => popOf(p) >= POP_HUB && spotList.value.some((s) => km(s, placePt(p)) <= LOAD_HUB_KM)));

/** Every station built, to 0.001 degree (about 100 m), as one string (so what hangs on it moves only when one is built or moved) */
const builtPoints = computed(() => {
  const w = world.value;
  return w ? w.save.stations.filter((s) => s.built).map((s) => `${s.lng.toFixed(3)},${s.lat.toFixed(3)}`).sort().join(";") : "";
});
/** The towns (under 100 000) the player has a station in: each is a link in a chain, a hub of its own for the towns beyond */
const served = computed<Place[]>(() => {
  const pts = builtPoints.value ? builtPoints.value.split(";").map((x) => x.split(",").map(Number) as [number, number]) : [];
  return pts.length ? towns.value.filter((p) => popOf(p) < POP_HUB && pts.some((s) => km(s, placePt(p)) <= placeKmOf(popOf(p)))) : [];
});

/** The subsidies the map offers: round each hub its spokes (each pair once, the bigger of the two the hub), and round each
 * town the player has reached a few more up to 60 km on (so a line goes on town by town: Luxembourg, Trier, Wittlich, ...) */
export const subsidyDefs = computed<SubsidyDef[]>(() => {
  const all = towns.value, out = new Map<string, SubsidyDef>();
  const roots = [...hubs.value.map((h) => ({ h, chain: false })), ...served.value.map((h) => ({ h, chain: true }))];
  for (const { h, chain } of roots) {
    const hp = placePt(h), [lo, hi, most] = chain ? [CHAIN_MIN_KM, CHAIN_MAX_KM, CHAIN_SPOKES] : [SPOKE_MIN_KM, SPOKE_MAX_KM, SPOKES_PER_HUB];
    const near = all
      .map((p) => ({ p, d: km(hp, placePt(p)) }))
      .filter(({ p, d }) => p !== h && d >= lo && d <= hi)
      .sort((a, b) => popOf(b.p) / (b.d + 30) - popOf(a.p) / (a.d + 30));
    const chosen: Place[] = [];
    for (const { p } of near) {
      if (chosen.length >= most) break;
      if (chosen.some((c) => km(placePt(c), placePt(p)) < SPOKE_CLEAR_KM)) continue;
      chosen.push(p);
      const [big, small] = !chain && popOf(p) > popOf(h) ? [p, h] : [h, p];
      const id = idOf(big, small), def = defOf(id);
      if (def && !out.has(id)) out.set(id, def);
    }
  }
  // a place is offered once, from the hub nearest to it (a town 100 km from seven hubs is not seven offers)
  const byPlace = new Map<string, SubsidyDef>();
  for (const d of out.values()) {
    const k = `${d.place[0].toFixed(3)},${d.place[1].toFixed(3)}`, was = byPlace.get(k);
    if (!was || km(d.hub, d.place) < km(was.hub, was.place)) byPlace.set(k, d);
  }
  return [...byPlace.values()];
});

export const HUB_KM = 12;
/** an offer shows once a station is built this near the hub, or this near the place */
export const OFFER_HUB_KM = 40, OFFER_PLACE_KM = 60;
/** the grant covers this share of the build still to do, at this price a km (US$ millions) and detour on the straight line */
export const GRANT_SHARE = 0.6, BUILD_M_PER_KM = 30, DETOUR = 1.25;
/** At a lower economy scale (game/economyChoices.ts) fares are worth less while building costs are the same, so a grant
 * of a share of the build would swamp them: the grant share falls to half at 1x and the bonus share (of the fares) doubles. */
const lowness = (economy: number) => 1 - Math.min(1, Math.max(0.01, economy / 100));
export const grantShareAt = (economy: number) => GRANT_SHARE * (1 - 0.5 * lowness(economy));
/** the fine for missing the deadline, times the grant; the deadline in game days after taking it */
export const FINE_TIMES = 1.25, DEADLINE_DAYS = 120;
/** the bonus: this share of the fares the network earns a ride, paid on each boarding at the place's stations (the average
 * day's figure), for this many game days after the connection. A share rather than a sum so it follows the fares' scale
 * (`ECONOMY`, fares are 100 times a real day's) and the fare level the player sets. */
const BONUS_BASE = 0.25;
export const BONUS_DAYS = 3650;
export const bonusShareAt = (economy: number) => BONUS_BASE * (1 + lowness(economy));

/** The network's fares a ride, US$ millions, over the last week of days with rides; 0 before any. */
function farePerRide(): number {
  const days = (moneyState.peek()?.ledger ?? []).filter((d) => (d.rides ?? 0) > 0).slice(-7);
  const rides = days.reduce((s, d) => s + (d.rides ?? 0), 0);
  return rides > 0 ? days.reduce((s, d) => s + d.fares, 0) / rides : 0;
}

/** The two ends as the card shows them: `from` the one the player has built nearer to, `to` the one to go to (the card jumps there) */
export interface Ends { from: { name: string; at: [number, number] }; to: { name: string; at: [number, number] }; km: number }
export interface Offer { def: SubsidyDef; gapKm: number; grant: number; fine: number; ends: Ends }

const rad = Math.PI / 180;
function km(a: [number, number], b: [number, number]): number {
  const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function endsOf(built: readonly { lng: number; lat: number }[], d: SubsidyDef): Ends {
  const near = (at: [number, number]) => built.reduce((m, s) => Math.min(m, km([s.lng, s.lat], at)), Infinity);
  const hub = { name: d.hubName, at: d.hub }, place = { name: d.name, at: d.place };
  const between = km(d.hub, d.place);
  return near(d.hub) <= near(d.place) ? { from: hub, to: place, km: between } : { from: place, to: hub, km: between };
}

/** Whether the running lines join a built stop at the place to one in the hub: lines sharing a built station are one
 * network, so a change on the way (Munich - Murnau, then Murnau - Oberammergau) counts. */
function connected(w: WorldView, d: SubsidyDef): boolean {
  const byId = stationsById(w);
  const up = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (up.get(r) !== r) r = up.get(r)!;
    for (let x = a; x !== r;) { const n = up.get(x)!; up.set(x, r); x = n; }
    return r;
  };
  for (const l of w.save.lines) {
    const st = w.lineStats[l.id];
    if (!st || st.bus || st.status !== "running" || l.twinOf) continue;
    let first: string | null = null;
    for (const id of l.stops) {
      if (!byId.get(id)?.built) continue;
      if (!up.has(id)) up.set(id, id);
      if (first === null) first = id;
      else up.set(find(id), find(first));
    }
  }
  const places = new Set<string>(), hubs = new Set<string>();
  for (const id of up.keys()) {
    const s = byId.get(id)!;
    const p: [number, number] = [s.lng, s.lat];
    if (km(p, d.place) <= d.placeKm) places.add(find(id));
    if (km(p, d.hub) <= (d.hubKm ?? HUB_KM)) hubs.add(find(id));
  }
  for (const r of places) if (hubs.has(r)) return true;
  return false;
}

/** Boardings a day (the average day's result) at the built stations at the place. */
function boardingsAt(w: WorldView, d: SubsidyDef): number {
  const v = mainDemandByDay.peek()[AVERAGE_DAY]?.view;
  if (!v) return 0;
  const byId = stationsById(w);
  let n = 0;
  for (const [id, sd] of v.stations) {
    const s = byId.get(id);
    if (s?.built && km([s.lng, s.lat], d.place) <= d.placeKm) n += sd.boardings;
  }
  return n;
}

const active = () => {
  const m = moneyState.value;
  return !!m && m.mode !== "sandbox" && !coopRole.value;
};

/** The day the game is on, the ledger's day number. */
export const subsidyDay = computed(() => moneyState.value?.ledger.at(-1)?.day);

/** What is on offer now: places not yet taken or turned down, near what the player has built, and not already joined. */
export const subsidyOffers = computed<Offer[]>(() => {
  const w = world.value, m = moneyState.value;
  if (!w || !m || !active()) return [];
  const have = m.subsidies ?? {};
  const built = w.save.stations.filter((s) => s.built);
  if (!built.length) return [];
  const out: Offer[] = [];
  for (const def of subsidyDefs.value) {
    if (have[def.id]) continue;
    let toHub = Infinity, toPlace = Infinity;
    for (const s of built) {
      const p: [number, number] = [s.lng, s.lat];
      toHub = Math.min(toHub, km(p, def.hub));
      toPlace = Math.min(toPlace, km(p, def.place));
    }
    if (toHub > OFFER_HUB_KM && toPlace > OFFER_PLACE_KM) continue;
    if (connected(w, def)) continue;
    const gapKm = Math.max(3, toPlace);
    const grant = Math.round(grantShareAt(m.economy) * gapKm * DETOUR * BUILD_M_PER_KM);
    out.push({ def, gapKm, grant, fine: Math.round(grant * FINE_TIMES), ends: endsOf(built, def) });
  }
  return out;
});

/** The subsidies in the save, with their places. */
export const subsidyRecords = computed<{ def: SubsidyDef; rec: SubsidyRec; ends: Ends }[]>(() => {
  const have = moneyState.value?.subsidies ?? {};
  const built = (world.value?.save.stations ?? []).filter((s) => s.built);
  return Object.entries(have).flatMap(([id, rec]) => { const def = defOf(id); return def && rec.status !== "declined" ? [{ def, rec, ends: endsOf(built, def) }] : []; });
});

export function acceptSubsidy(o: Offer) {
  const day = subsidyDay.peek();
  if (day === undefined) return;
  postSubsidy({ kind: "subsidy", op: "accept", id: o.def.id, day, grant: o.grant, fine: o.fine, deadline: day + DEADLINE_DAYS });
}
export function declineSubsidy(o: Offer) {
  const day = subsidyDay.peek();
  if (day !== undefined) postSubsidy({ kind: "subsidy", op: "decline", id: o.def.id, day });
}

// Work the taken ones: connected -> done; deadline passed -> fail; done -> the day's bonus.
let posted = new Set<string>(), postedGame = -1;
effect(() => {
  const g = gameStamp.value;
  if (g !== postedGame) { postedGame = g; posted = new Set(); }
  const w = world.value, m = moneyState.value, day = subsidyDay.value;
  if (!w || !m || day === undefined || !active()) return;
  for (const [id, rec] of Object.entries(m.subsidies ?? {})) {
    const def = defOf(id);
    if (!def) continue;
    if (rec.status === "active") {
      const op = connected(w, def) ? "done" : day > rec.deadline ? "fail" : null;
      const k = `${id}:${op}`;
      if (!op || posted.has(k)) continue;
      posted.add(k);
      postSubsidy({ kind: "subsidy", op, id, day });
    } else if (rec.status === "done" && rec.doneDay !== undefined && day <= rec.doneDay + BONUS_DAYS && (rec.paidDay === undefined || day > rec.paidDay)) {
      const k = `${id}:pay:${day}`;
      if (posted.has(k)) continue;
      const n = boardingsAt(w, def), fare = farePerRide();
      if (!(n > 0) || !(fare > 0)) continue;
      posted.add(k);
      postSubsidy({ kind: "subsidy", op: "pay", id, day, amount: n * fare * bonusShareAt(m.economy) });
    }
  }
});

// Load the place lists the offers are worked out from: round what the player built, then round each hub found.
effect(() => {
  if (!active()) return;
  for (const [lng, lat] of spotList.value) void loadPlacesNear(lng, lat, LOAD_BUILT_KM);
});
effect(() => {
  if (!active()) return;
  for (const h of hubs.value) void loadPlacesNear(h.lng, h.lat, LOAD_HUB_KM);
  for (const h of served.value) void loadPlacesNear(h.lng, h.lat, CHAIN_MAX_KM);
});
