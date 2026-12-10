// Fork (dev): the train types a rail line can run. Mirrors `TRAIN_TYPES` in sim/src/track/params.rs (the sim
// is what applies them; this table is for the menu and the cost estimates, so keep the two in step).

export type TrainTypeInfo = {
  /** i18n key stem: trainTypes.<id>, trainTypes.<id>Tip */
  id: "regional" | "commuter" | "railbus" | "longhaul" | "highspeed";
  /** riders a car holds against the standard car's */
  riders: number;
  /** car price against the standard car's */
  price: number;
  /** running cost against the standard train's */
  run: number;
  /** top speed, km/h */
  vKmh: number;
  /** most cars in a train, 0 for as the platforms allow */
  maxCars: number;
  /** 1 to 5; kept and shown, not yet used by demand (todo: comfort calculation) */
  comfort: number;
  /** needs electrified track once that exists; not used yet */
  electric: boolean;
  /** the line runs high-speed trains (the sim's own `fast` kind, not a sim type) */
  fast?: boolean;
};

export const TRAIN_TYPES: readonly TrainTypeInfo[] = [
  { id: "regional", riders: 1.0, price: 1.0, run: 1.0, vKmh: 160, maxCars: 0, comfort: 3, electric: true },
  { id: "commuter", riders: 1.45, price: 1.4, run: 1.25, vKmh: 160, maxCars: 0, comfort: 2, electric: true },
  { id: "railbus", riders: 0.4, price: 0.4, run: 0.5, vKmh: 120, maxCars: 2, comfort: 2, electric: false },
  { id: "longhaul", riders: 0.8, price: 1.7, run: 1.3, vKmh: 160, maxCars: 0, comfort: 5, electric: true },
  // not in the sim's table: choosing it makes the line a high-speed one (`fast`), with that kind's own fleet and prices
  { id: "highspeed", riders: 1.0, price: 1.0, run: 1.0, vKmh: 320, maxCars: 0, comfort: 4, electric: true, fast: true },
];
/** The index of the high-speed type. */
export const HIGH_SPEED = 4;
/** The type a line shows: high-speed lines are the last. */
export const lineTypeOf = (st: { fast: boolean; ttype: number }): number => (st.fast ? HIGH_SPEED : st.ttype);

/** The type of an index (out of range is the standard train). */
export const trainType = (i: number): TrainTypeInfo => TRAIN_TYPES[i] ?? TRAIN_TYPES[0];

/** Fork (dev): a bus line's vehicle is its `ttype` (the sim's `MINIBUS_TYPE`, `MIDIBUS_TYPE`): 0 a bus, 1 a minibus, 2 a midibus, each
 * with a fleet and prices of its own (`MoneyState.fleetMini`, `miniPrice`, `runCostMiniKm`, and the Midi ones). `BUS_SIZE_RIDERS` are
 * its riders against a bus's. */
export const MINIBUS = 1;
export const MIDIBUS = 2;
export const BUS_SIZE_RIDERS = [1, 0.4, 0.65] as const;
/** A bus line's vehicle size: 0 a bus (and every line that is no bus line), 1 a minibus, 2 a midibus. */
export const busSize = (st: { bus?: { ferry?: unknown } | undefined; ttype: number }): 0 | 1 | 2 => (st.bus && !st.bus.ferry && (st.ttype === MINIBUS || st.ttype === MIDIBUS) ? (st.ttype as 1 | 2) : 0);
type BusRuns = { runCostBusKm: number; runCostMiniKm: number; runCostMidiKm: number };
/** What a bus line's vehicle costs to run a km, real US$. */
export const busRunKm = (m: BusRuns, st: Parameters<typeof busSize>[0]): number => [m.runCostBusKm, m.runCostMiniKm, m.runCostMidiKm][busSize(st)];
type BusStocks = { fleetBus: number; busesNeeded: number; busPrice: number; fleetMini: number; minibusesNeeded: number; miniPrice: number; fleetMidi: number; midibusesNeeded: number; midiPrice: number };
/** [owned, needed, price US$M] of the fleet a bus line's vehicles come from. */
export const busStock = (m: BusStocks, st: Parameters<typeof busSize>[0]): [number, number, number] => {
  const s = busSize(st);
  return s === MINIBUS ? [m.fleetMini, m.minibusesNeeded, m.miniPrice] : s === MIDIBUS ? [m.fleetMidi, m.midibusesNeeded, m.midiPrice] : [m.fleetBus, m.busesNeeded, m.busPrice];
};
