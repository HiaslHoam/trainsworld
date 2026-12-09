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
