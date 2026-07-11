import * as Cesium from "cesium";

/**
 * Catalog of base maps and data overlays, all free and key-less:
 *  - Esri tile services (satellite, topo, boundaries) — free for dev use
 *  - OpenStreetMap / CARTO basemaps — ODbL, attribution in credits
 *  - NASA GIBS WMTS (night lights, NO2, land temperature) — open data
 *  - WAQI air-quality tiles (demo token) and RainViewer radar — free tiers
 */

export interface LayerDef {
  id: string;
  label: string;
  icon: string;
  /** Overlay transparency; base layers stay opaque. */
  alpha?: number;
  /** Build the provider. Async so overlays like RainViewer can look up state. */
  create: () => Cesium.ImageryProvider | Promise<Cesium.ImageryProvider>;
}

const template = (
  url: string,
  credit: string,
  options: Partial<Cesium.UrlTemplateImageryProvider.ConstructorOptions> = {},
) =>
  new Cesium.UrlTemplateImageryProvider({
    url,
    credit: new Cesium.Credit(credit),
    ...options,
  });

const gibs = (layer: string, maxLevel: number) =>
  template(
    `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}` +
      `/default/default/GoogleMapsCompatible_Level${maxLevel}/{z}/{y}/{x}.png`,
    "NASA GIBS / EOSDIS",
    { maximumLevel: maxLevel },
  );

const carto = (style: string) =>
  template(
    `https://{s}.basemaps.cartocdn.com/${style}/{z}/{x}/{y}.png`,
    "© OpenStreetMap contributors © CARTO",
    { subdomains: ["a", "b", "c", "d"], maximumLevel: 19 },
  );

export const BASE_LAYERS: LayerDef[] = [
  {
    id: "satellite",
    label: "Satellite",
    icon: "🛰️",
    create: () =>
      template(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        "Esri, Maxar, Earthstar Geographics",
        { maximumLevel: 19 },
      ),
  },
  {
    id: "streets",
    label: "Streets",
    icon: "🗺️",
    create: () =>
      new Cesium.OpenStreetMapImageryProvider({ url: "https://tile.openstreetmap.org/" }),
  },
  {
    id: "terrain",
    label: "Terrain",
    icon: "⛰️",
    create: () =>
      template(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
        "Esri, HERE, Garmin, FAO, NOAA",
        { maximumLevel: 19 },
      ),
  },
  { id: "dark", label: "Dark", icon: "🌑", create: () => carto("dark_all") },
  { id: "skeleton", label: "Skeleton", icon: "🦴", create: () => carto("light_nolabels") },
  {
    id: "night",
    label: "Night lights",
    icon: "🌃",
    create: () => gibs("VIIRS_Black_Marble", 8),
  },
];

/** Catalog order is also stacking order, bottom to top — keep borders last
 * so country lines and place names stay readable above the heatmaps. */
export const OVERLAYS: LayerDef[] = [
  {
    id: "aqi",
    label: "Air quality",
    icon: "😷",
    alpha: 0.85,
    // Real-time station AQI heatmap. The shared demo token is fine for
    // development; a free personal token from aqicn.org/data-platform/token
    // removes its limits.
    create: () =>
      template(
        "https://tiles.waqi.info/tiles/usepa-aqi/{z}/{x}/{y}.png?token=demo",
        "World Air Quality Index project",
        { maximumLevel: 12 },
      ),
  },
  {
    id: "no2",
    label: "NO₂ pollution",
    icon: "🏭",
    alpha: 0.65,
    create: () => gibs("OMI_Nitrogen_Dioxide_Tropo_Column", 6),
  },
  {
    id: "temperature",
    label: "Temperature",
    icon: "🌡️",
    alpha: 0.6,
    create: () => gibs("MODIS_Terra_Land_Surface_Temp_Day", 7),
  },
  {
    id: "rain",
    label: "Rain radar",
    icon: "🌧️",
    alpha: 0.7,
    create: async () => {
      // RainViewer serves radar frames keyed by timestamped paths; ask its
      // index for the newest composite frame, then tile from it.
      const resp = await fetch("https://api.rainviewer.com/public/weather-maps.json");
      if (!resp.ok) throw new Error(`rainviewer: HTTP ${resp.status}`);
      const index = (await resp.json()) as {
        host: string;
        radar: { past: { path: string }[] };
      };
      const latest = index.radar.past.at(-1);
      if (!latest) throw new Error("rainviewer: no radar frames");
      return template(
        `${index.host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`,
        "RainViewer",
        { maximumLevel: 12 },
      );
    },
  },
  {
    id: "borders",
    label: "Borders & labels",
    icon: "🏳️",
    create: () =>
      template(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
        "Esri",
        { maximumLevel: 19 },
      ),
  },
];

/** Wrap a LayerDef into a Cesium ImageryLayer (handles async providers). */
export function toImageryLayer(def: LayerDef): Cesium.ImageryLayer {
  const layer = Cesium.ImageryLayer.fromProviderAsync(
    Promise.resolve(def.create()),
    {},
  );
  if (def.alpha !== undefined) layer.alpha = def.alpha;
  return layer;
}
