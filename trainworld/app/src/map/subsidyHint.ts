// Fork (dev): the line from the end a government subsidy offer starts at to the end it goes to, drawn while the pointer is on
// the offer's card in the Money tab (game/subsidies.ts `subsidyHint`).

import { effect } from "@preact/signals";
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
import { subsidyHint } from "../game/subsidies";

const ID = "subsidy-hint";

export function startSubsidyHint(map: MlMap): () => void {
  const data = (): GeoJSON.FeatureCollection => {
    const h = subsidyHint.peek();
    return {
      type: "FeatureCollection",
      features: h ? [
        { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [h.from, h.to] } },
        { type: "Feature", properties: {}, geometry: { type: "MultiPoint", coordinates: [h.from, h.to] } },
      ] : [],
    };
  };
  const add = () => {
    if (!map.getSource(ID)) map.addSource(ID, { type: "geojson", data: data() });
    if (!map.getLayer(ID + "-line")) map.addLayer({ id: ID + "-line", type: "line", source: ID, filter: ["==", "$type", "LineString"], layout: { "line-cap": "round" }, paint: { "line-color": "#d9822b", "line-width": 3, "line-dasharray": [2, 1.5], "line-opacity": 0.9 } });
    if (!map.getLayer(ID + "-ends")) map.addLayer({ id: ID + "-ends", type: "circle", source: ID, filter: ["==", "$type", "Point"], paint: { "circle-radius": 6, "circle-color": "#ffffff", "circle-stroke-color": "#d9822b", "circle-stroke-width": 3 } });
  };
  map.on("style.load", add);
  if (map.isStyleLoaded()) add();
  const stop = effect(() => {
    subsidyHint.value;
    (map.getSource(ID) as GeoJSONSource | undefined)?.setData(data());
  });
  return () => { stop(); map.off("style.load", add); };
}
