// Fork (dev): a side-on sketch of a train type: its cars in a row, two units coupled in double traction.
// Each type has its own look: the regional EMU (red band, pantograph), the double-deck commuter (two
// window rows), the railbus (short, red, diesel pack on the roof) and the long-distance train (long
// streamlined cars, blue stripe, a dark window band).

import type { ComponentChildren } from "preact";
import type { TrainTypeInfo } from "../../game/trainTypes";

type Look = {
  /** car length, height and the height of the wheels' axle above the rails */
  len: number; h: number;
  body: string; band: string; roof: string;
  /** window rows: [count, top of the row from the car's roof, window height] */
  rows: [number, number, number][];
  /** the nose of an end car: how far the slant reaches into the car, and its height share */
  nose: number;
  pantograph: boolean; diesel: boolean;
  /** wheels at the ends (bogies) or under the middle (a two-axle car) */
  bogies: boolean;
};

const LOOKS: Record<TrainTypeInfo["id"], Look> = {
  regional: { len: 66, h: 30, body: "#e4e7ec", band: "#c8102e", roof: "#8b93a1", rows: [[5, 6, 9]], nose: 12, pantograph: true, diesel: false, bogies: true },
  commuter: { len: 64, h: 44, body: "#e9ecf0", band: "#e8780a", roof: "#8b93a1", rows: [[5, 5, 8], [5, 22, 8]], nose: 5, pantograph: true, diesel: false, bogies: true },
  railbus: { len: 50, h: 28, body: "#cf2b2b", band: "#f3f3f3", roof: "#6d7480", rows: [[3, 6, 10]], nose: 4, pantograph: false, diesel: true, bogies: false },
  longhaul: { len: 76, h: 31, body: "#f3f5f8", band: "#1c4f9e", roof: "#7d8695", rows: [[1, 6, 8]], nose: 26, pantograph: true, diesel: false, bogies: true },
  highspeed: { len: 80, h: 31, body: "#f6f7f9", band: "#c8102e", roof: "#7d8695", rows: [[1, 7, 7]], nose: 44, pantograph: true, diesel: false, bogies: true },
};

/** A car's look: the commuter is a Desiro HC, normal-height end cars with the cab and double-deck cars between them. */
function lookOf(id: TrainTypeInfo["id"], first: boolean, last: boolean): Look {
  const k = LOOKS[id];
  if (id === "commuter" && (first || last)) return { ...k, len: 56, h: 31, rows: [[4, 6, 9]], nose: 13 };
  if (id === "commuter") return { ...k, nose: 0 };
  return k;
}

const GAP = 3, UNIT_GAP = 12, WHEEL = 4.2, PAD = 6;

/** Width a train of `units` units of `cars` cars each takes, user units of the drawing. */
export function sketchWidth(id: TrainTypeInfo["id"], cars: number, units: number): number {
  let w = 2 * PAD + (units - 1) * UNIT_GAP + units * (cars - 1) * GAP;
  for (let c = 0; c < cars; c++) w += units * lookOf(id, c === 0, c === cars - 1).len;
  return w;
}

/** One car at `x`; `first` and `last` mark the ends of a unit, where the cab and nose are. `lead` carries the pantograph. */
function Car({ id, x, first, last, lead, ground }: { id: TrainTypeInfo["id"]; x: number; first: boolean; last: boolean; lead: boolean; ground: number }) {
  const k = lookOf(id, first, last);
  const top = ground - WHEEL * 2 - k.h, bot = ground - WHEEL * 2 + 2;
  const L = k.len, n = k.nose;
  // outline: the nose slants from the roof to the sill at the unit's ends
  const nl = first ? n : 0, nr = last ? n : 0;
  const body = `M${x + nl} ${top} L${x + L - nr} ${top} L${x + L} ${top + (nr ? k.h * 0.45 : 0)} L${x + L} ${bot} L${x} ${bot} L${x} ${top + (nl ? k.h * 0.45 : 0)} Z`;
  const bandY = top + k.h * 0.62, bandH = id === "longhaul" ? 3 : k.h * 0.14;
  const parts: ComponentChildren[] = [];
  // windows
  k.rows.forEach(([count, dy, wh], r) => {
    const x0 = x + (first ? n + 4 : 6), x1 = x + L - (last ? n + 4 : 6);
    if (id === "longhaul" || id === "highspeed") {
      parts.push(<rect key={"w" + r} x={x0} y={top + dy} width={x1 - x0} height={wh} rx={2} fill="#2b3547" />);
      return;
    }
    const w = (x1 - x0) / count;
    for (let i = 0; i < count; i++) parts.push(<rect key={`w${r}${i}`} x={x0 + i * w + 1.2} y={top + dy} width={w - 2.4} height={wh} rx={1.4} fill="#33415a" />);
  });
  // the cab window of an end car
  if (first || last) {
    const fx = first ? x + 3 : x + L - 3 - Math.max(8, n * 0.6);
    const fw = Math.max(8, n * 0.6);
    if (id !== "longhaul" && id !== "highspeed") parts.push(<rect key="cab" x={fx} y={top + 5} width={fw} height={id === "commuter" ? 10 : 10} rx={2} fill="#33415a" />);
  }
  return (
    <g>
      <path d={body} fill={k.body} stroke="var(--text)" stroke-width="0.9" stroke-linejoin="round" />
      <rect x={x + 0.5} y={bandY} width={L - 1} height={bandH} fill={k.band} />
      {parts}
      {/* roof gear */}
      {k.pantograph && lead && (
        <g stroke="var(--text)" stroke-width="1.1" fill="none" stroke-linecap="round">
          <path d={`M${x + L / 2 - 7} ${top} L${x + L / 2 - 1} ${top - 8} L${x + L / 2 + 5} ${top}`} />
          <path d={`M${x + L / 2 - 6} ${top - 8.5} H${x + L / 2 + 4}`} />
        </g>
      )}
      {k.diesel && <rect x={x + L / 2 - 9} y={top - 5} width={18} height={5} rx={1.2} fill={k.roof} stroke="var(--text)" stroke-width="0.7" />}
      {/* running gear */}
      {(k.bogies ? [x + L * 0.17, x + L * 0.31, x + L * 0.69, x + L * 0.83] : [x + L * 0.25, x + L * 0.75]).map((cx, i) => (
        <circle key={"wh" + i} cx={cx} cy={ground - WHEEL} r={WHEEL} fill="#2a2f38" stroke="var(--text)" stroke-width="0.6" />
      ))}
    </g>
  );
}

/** A train of `cars` cars a unit (and `units` units coupled) of the type, drawn along rails and fitted to `width` px when given. */
export function TrainSketch({ type, cars, units = 1, width, label }: { type: TrainTypeInfo; cars: number; units?: number; width?: number; label?: string }) {
  const id = type.id;
  const per = Math.max(1, cars), us = Math.max(1, units);
  const W = sketchWidth(id, per, us);
  const H = 68;
  const ground = H - 4;
  const out: ComponentChildren[] = [];
  let x = PAD;
  for (let u = 0; u < us; u++) {
    for (let c = 0; c < per; c++) {
      out.push(<Car key={`${u}-${c}`} id={id} x={x} first={c === 0} last={c === per - 1} lead={per === 1 ? true : c === 1 || (per === 2 && c === 1)} ground={ground} />);
      x += lookOf(id, c === 0, c === per - 1).len + (c === per - 1 ? (u === us - 1 ? 0 : UNIT_GAP) : GAP);
    }
    // the coupler between two units
    if (u < us - 1) {
      const cx = x - UNIT_GAP;
      out.push(<line key={"cp" + u} x1={cx - 1} x2={cx + UNIT_GAP + 1} y1={ground - 12} y2={ground - 12} stroke="var(--text)" stroke-width="2" stroke-linecap="round" />);
    }
  }
  const style = width ? { width: `${Math.min(width, W * 3)}px` } : undefined;
  return (
    <svg class="train-sketch" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} style={style} preserveAspectRatio="xMidYMax meet">
      <line x1={0} x2={W} y1={ground} y2={ground} stroke="var(--text)" stroke-width="1.2" opacity="0.55" />
      {out}
    </svg>
  );
}
