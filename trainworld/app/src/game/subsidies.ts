// Fork change (dev, 2026-12): government subsidies for rural connections.
// The game looks at what is built and offers a subsidy for a connection a region wants but fares alone would
// not pay for (a commuter line into the hills, a branch to a market town). The player takes it or turns it
// down. Taking it pays a grant now toward the build; if the connection (a running line with a built stop at
// the place and one in the hub city, on one line or through changes) is not there by the deadline, the fine is taken. Once it is, a bonus
// is paid each game day per boarding at the place's stations, for ten years.
//
// The page works the offers out and posts each move to the clock worker (`postSubsidy`), which keeps the
// records in the save header (`subsidies`) and moves the cash. Not offered in a sandbox or a co-op game.
// To add a place: one row in SUBSIDIES; to start another region, add its rows (hub = the city it joins).

import { computed, effect } from "@preact/signals";
import { mainDemandByDay } from "./demand";
import { AVERAGE_DAY } from "./days";
import { coopRole } from "./coop";
import { moneyState } from "./money";
import { stationsById, world } from "./world";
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
}

const MUNICH: [number, number] = [11.5755, 48.1372];
const bavaria = (id: string, name: string, place: [number, number]): SubsidyDef => ({ id, name, hubName: "Munich", place, hub: MUNICH, placeKm: 3 });

const LUXEMBOURG: [number, number] = [6.1296, 49.6116];
const lux = (id: string, name: string, place: [number, number]): SubsidyDef => ({ id, name, hubName: "Luxembourg", place, hub: LUXEMBOURG, placeKm: 3 });

/** Bavaria, from Munich; stops within HUB_KM of the hub's centre are in the hub */
export const SUBSIDIES: readonly SubsidyDef[] = [
  bavaria("bayrischzell", "Bayrischzell", [11.9794, 47.6757]),
  bavaria("wasserburg", "Wasserburg am Inn", [12.2313, 48.0614]),
  bavaria("lenggries", "Lenggries", [11.5703, 47.6806]),
  bavaria("oberammergau", "Oberammergau", [11.0617, 47.5961]),
  bavaria("fuessen", "Füssen", [10.7012, 47.5702]),
  bavaria("landsberg", "Landsberg am Lech", [10.8714, 48.0486]),
  bavaria("muehldorf", "Mühldorf am Inn", [12.5237, 48.2457]),
  bavaria("mittenwald", "Mittenwald", [11.2623, 47.4426]),
  // Luxembourg and its neighbours, up the Moselle to Koblenz (fork: a start where the country is small and the lines must cross borders)
  lux("arlon", "Arlon", [5.8167, 49.6833]),
  lux("diekirch", "Diekirch", [6.1594, 49.8683]),
  lux("thionville", "Thionville", [6.1581, 49.3579]),
  lux("metz", "Metz", [6.1757, 49.1193]),
  lux("trier", "Trier", [6.6371, 49.7596]),
  lux("wittlich", "Wittlich", [6.8929, 49.9871]),
  lux("cochem", "Cochem", [7.1665, 50.1461]),
  lux("koblenz", "Koblenz", [7.589, 50.3569]),
  lux("saarbruecken", "Saarbrücken", [6.9969, 49.2402]),
];

export const HUB_KM = 12;
/** an offer shows once a station is built this near the hub, or this near the place */
export const OFFER_HUB_KM = 40, OFFER_PLACE_KM = 60;
/** the grant covers this share of the build still to do, at this price a km (US$ millions) and detour on the straight line */
export const GRANT_SHARE = 0.6, BUILD_M_PER_KM = 30, DETOUR = 1.25;
/** the fine for missing the deadline, times the grant; the deadline in game days after taking it */
export const FINE_TIMES = 1.25, DEADLINE_DAYS = 120;
/** the bonus: US$ a boarding at the place's stations (the average day's figure), for this many game days after the connection */
export const BONUS_USD = 15, BONUS_DAYS = 3650;

export interface Offer { def: SubsidyDef; gapKm: number; grant: number; fine: number }

const rad = Math.PI / 180;
function km(a: [number, number], b: [number, number]): number {
  const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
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
    if (km(p, d.hub) <= HUB_KM) hubs.add(find(id));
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
  for (const def of SUBSIDIES) {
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
    const grant = Math.round(GRANT_SHARE * gapKm * DETOUR * BUILD_M_PER_KM);
    out.push({ def, gapKm, grant, fine: Math.round(grant * FINE_TIMES) });
  }
  return out;
});

/** The subsidies in the save, with their places. */
export const subsidyRecords = computed<{ def: SubsidyDef; rec: SubsidyRec }[]>(() => {
  const have = moneyState.value?.subsidies ?? {};
  return SUBSIDIES.flatMap((def) => (have[def.id] && have[def.id].status !== "declined" ? [{ def, rec: have[def.id] }] : []));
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
    const def = SUBSIDIES.find((d) => d.id === id);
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
      const n = boardingsAt(w, def);
      if (!(n > 0)) continue;
      posted.add(k);
      postSubsidy({ kind: "subsidy", op: "pay", id, day, amount: (n * BONUS_USD) / 1e6 });
    }
  }
});
