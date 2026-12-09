// Fork (dev): the train panel, centred like the schedule panel: opened from a rail line's panel, it
// shows the four train types as sketches, the chosen type's figures, and the train's length in cars
// and its traction (one unit or two coupled). High speed is one of the types.

import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { CAR_M, CRUSH_PER_CAR, RATED_PER_CAR } from "../../game/boarding";
import { money, trainCostLine, trainKind, speed } from "../../game/format";
import { liveMoney, moneyState } from "../../game/money";
import { lineTypeOf, TRAIN_TYPES, trainType } from "../../game/trainTypes";
import type { LineInput, LineStats } from "../../game/types";
import type { MoneyState } from "../../workers/protocol";
import { edit, fleetOf, linesById, stationsById, world } from "../../game/world";
import { t, tNumber } from "../../i18n";
import { useModalDialog } from "../Modal";
import { Chip, Icon, Segmented, Stepper } from "../widgets";
import { carsText } from "./schedule";
import { TrainSketch } from "./TrainSketch";

/** The line whose train panel is open (its id), or null. */
export const trainShown = signal<string | null>(null);

/** A line the panel is for: an ordinary rail line (high-speed, tram, bus and ferry lines have no types). */
export const typed = (st: LineStats | undefined): st is LineStats => !!st && !st.tram && !st.bus;

/** The line panel's button: the open train panel, a sketch of the line's train on it. */
export function TrainButton({ l, st }: { l: LineInput; st: LineStats }) {
  if (!typed(st)) return null;
  const tt = trainType(lineTypeOf(st));
  const tip = t("trainPanel.open");
  return (
    <button class="train-open" aria-label={tip} data-tip={tip} onClick={() => (trainShown.value = l.id)}>
      <TrainSketch type={tt} cars={Math.max(1, Math.min(4, st.double ? Math.ceil(st.cars / 2) : st.cars))} units={st.double ? 2 : 1} />
      <span class="train-open-name">{t(`trainTypes.${tt.id}`)}</span>
    </button>
  );
}

function Stars({ n }: { n: number }) {
  return <span class="train-comfort" aria-label={`${n} / 5`}>{[1, 2, 3, 4, 5].map((i) => <i key={i} class={i <= n ? "on" : ""} />)}</span>;
}

/** What buying the draft train costs beyond the spare cars, US$: the cars it needs in the fleet of its kind (a type's cars
 * count by its price) less those the line runs now and the spares. 0 for a line not running (its cars are bought when it starts). */
function draftCost(m: MoneyState | undefined, st: LineStats, ttype: number, total: number): number {
  if (!m || st.status !== "running") return 0;
  const trains = fleetOf(st), now = trainType(lineTypeOf(st)), to = trainType(ttype);
  if (to.fast) {
    // a high-speed fleet of its own: what the line needs in it, less its spare cars (those the line runs on it now count as owned)
    const own = st.fast ? st.cars * trains : 0;
    return Math.max(0, total * trains - own - Math.max(0, m.fleetFast - m.carsNeededFast)) * m.hsCarPrice;
  }
  const own = st.fast ? 0 : st.cars * trains * now.price;
  return Math.max(0, total * trains * to.price - own - Math.max(0, m.fleet - m.carsNeeded)) * m.carPrice;
}

function Body({ l, st }: { l: LineInput; st: LineStats }) {
  const m = moneyState.value;
  const cur = lineTypeOf(st);
  // the draft: nothing is bought until Purchase
  const [draft, setDraft] = useState({ type: cur, per: Math.max(1, st.double && !st.fast ? Math.round(st.cars / 2) : st.cars), double: st.double && !st.fast });
  const [busy, setBusy] = useState(false);
  const tt = trainType(draft.type);
  const units = draft.double && !tt.fast ? 2 : 1;
  const stations = world.value ? stationsById(world.value) : new Map();
  const plats = l.stops.map((s) => stations.get(s)).filter((s) => s !== undefined);
  const platCap = plats.length ? Math.max(1, Math.floor(Math.min(...plats.map((s) => s.length)) / CAR_M)) : 255;
  const perMax = Math.max(1, Math.min(tt.maxCars || 255, Math.floor(platCap / units) || 1));
  const per = Math.min(draft.per, perMax);
  const total = per * units;
  const curTotal = st.cars;
  const changed = draft.type !== cur || units !== (st.double && !st.fast ? 2 : 1) || total !== curTotal;
  const kind = m && (tt.fast ? trainKind(m, true) : trainKind(m, false, false, draft.type));
  const cost = draftCost(m ?? undefined, st, draft.type, total);
  const cash = liveMoney.value.cash;
  const poor = !!m && m.mode !== "sandbox" && cost > cash + 1e-6;
  const pick = (type: number) => setDraft((d) => ({ ...d, type, double: trainType(type).fast ? false : d.double }));
  const step = (d: number) => { const to = Math.max(1, Math.min(perMax, per + d)); if (to === per) return false; setDraft((x) => ({ ...x, per: to })); return true; };
  const buy = async () => {
    if (busy || !changed || poor) return;
    setBusy(true);
    try {
      const a = await edit({ op: "lineType", line: l.num, ttype: draft.type, double: units === 2, cars: total });
      if (a.ok) trainShown.value = null;
    } finally { setBusy(false); }
  };
  const now = trainType(cur);
  return (
    <div class="tp-body">
      <div class="tp-types" role="radiogroup">
        {TRAIN_TYPES.map((x, i) => (
          <button key={x.id} role="radio" aria-checked={i === draft.type} class={"tp-type" + (i === draft.type ? " on" : "") + (i === cur ? " now" : "")} onClick={() => pick(i)}>
            <TrainSketch type={x} cars={2} />
            <b>{t(`trainTypes.${x.id}`)}{i === cur && <em class="tp-now">{t("trainPanel.running")}</em>}</b>
            <span>{t(`trainTypes.${x.id}Tip`)}</span>
          </button>
        ))}
      </div>
      <div class="tp-main">
        <div class="tp-stage"><TrainSketch type={tt} cars={per} units={units} label={t(`trainTypes.${tt.id}`)} /></div>
        <ul class="rows tp-set">
          <li>
            <span class="grow">{t("trainPanel.cars")}</span>
            <Stepper value={carsText(per)} wide label={t("trainPanel.cars")} onStep={step} />
          </li>
          {!tt.fast && (
            <li>
              <span class="grow">{t("trainPanel.traction")}</span>
              <Segmented<boolean> options={[[false, t("trainPanel.single")], [true, t("trainPanel.double")]]} value={units === 2} onChange={(double) => setDraft((d) => ({ ...d, double }))} />
            </li>
          )}
        </ul>
        <table class="tp-figs">
          <tbody>
            <tr><th>{t("trainPanel.length")}</th><td>{t("trainPanel.lengthValue", { cars: carsText(total), units })}</td></tr>
            <tr><th>{t("trainPanel.carries")}</th><td>{t("trainPanel.carriesValue", { rated: tNumber(total * RATED_PER_CAR * tt.riders), crush: tNumber(total * CRUSH_PER_CAR * tt.riders) })}</td></tr>
            <tr><th>{t("trainPanel.perCar")}</th><td>{t("trainPanel.perCarValue", { riders: tt.riders, price: tt.fast && m ? Math.round(m.hsCarPrice / m.carPrice * 100) / 100 : tt.price, run: tt.fast && m ? Math.round(m.hsRunCostTrainKm / m.runCostTrainKm * 100) / 100 : tt.run })}</td></tr>
            {kind && <tr><th>{t("trainPanel.costs")}</th><td>{trainCostLine(kind)}</td></tr>}
            <tr><th>{t("trainPanel.topSpeed")}</th><td>{speed(tt.vKmh)}</td></tr>
            <tr><th>{t("trainPanel.maxCars")}</th><td>{tt.maxCars ? t("trainTypes.maxCars", { n: tt.maxCars }) : t("trainTypes.anyCars")}</td></tr>
            <tr><th>{t("trainPanel.comfort")}</th><td><Stars n={tt.comfort} /> <span class="tp-note">{t("trainPanel.comfortNote")}</span></td></tr>
            <tr><th>{t("trainPanel.drive")}</th><td>{t(tt.electric ? "trainTypes.electric" : "trainTypes.diesel")}</td></tr>
          </tbody>
        </table>
        <div class="tp-buy">
          <span class="tp-now-line">{t("trainPanel.now", { name: t(`trainTypes.${now.id}`), cars: carsText(curTotal) })}</span>
          <span data-tip={poor ? t("trainPanel.poor", { price: money(cost), cash: money(cash) }) : undefined}>
            <button class="btn primary" disabled={!changed || busy || poor} onClick={() => void buy()}>
              {!changed ? t("trainPanel.unchanged") : cost > 0 ? t("trainPanel.buy", { price: money(cost) }) : t("trainPanel.apply")}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

/** The train panel while `trainShown`; it closes when its line goes. */
export function TrainPanel() {
  const id = trainShown.value;
  const w = world.value;
  const l = id && w ? linesById(w).get(id) : undefined, st = l && w ? w.lineStats[l.id] : undefined;
  const open = !!l && typed(st);
  const dialog = useRef<HTMLDialogElement>(null);
  useModalDialog(dialog, open);
  useEffect(() => { if (id && w && !open) trainShown.value = null; }, [id, w, open]);
  if (!open || !l || !st) return null;
  const close = () => (trainShown.value = null);
  return (
    <dialog class="saves-panel train-panel" ref={dialog} aria-label={t("trainPanel.label", { line: l.name })}
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); close(); } }}>
      <div class="saves-inner">
        <div class="saves-head sp-title">
          <h2><Chip line={l} plain /><span class="sp-name">{l.name}</span><span class="sp-word">{t("trainPanel.title")}</span></h2>
          <button class="btn icon sp-close" autofocus aria-label={t("modal.close")} data-tip={t("modal.closeTip")} onClick={close}><Icon.cross /></button>
        </div>
        <Body key={l.id} l={l} st={st} />
      </div>
    </dialog>
  );
}
