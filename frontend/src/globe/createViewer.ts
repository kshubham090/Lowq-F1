import * as Cesium from "cesium";
import { BASE_LAYERS, toImageryLayer } from "../layers/basemaps";

/**
 * Create the Cesium globe with a satellite base layer (swappable via the
 * LayerBar). With a Cesium ion token we additionally get world terrain;
 * without one everything still works on the ellipsoid with zero credentials.
 */
export function createViewer(container: HTMLElement): Cesium.Viewer {
  const ionToken = import.meta.env.VITE_CESIUM_ION_TOKEN as string | undefined;

  const options: Cesium.Viewer.ConstructorOptions = {
    animation: false,
    timeline: false,
    geocoder: false, // we use our own Nominatim-backed search
    baseLayerPicker: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    homeButton: true,
    fullscreenButton: false,
    infoBox: true,
    selectionIndicator: true,
    baseLayer: toImageryLayer(BASE_LAYERS[0]),
  };

  if (ionToken) {
    Cesium.Ion.defaultAccessToken = ionToken;
    options.terrain = Cesium.Terrain.fromWorldTerrain();
  }

  const viewer = new Cesium.Viewer(container, options);

  // Double-click is reserved for finishing a region selection, not
  // Cesium's default entity-tracking behavior.
  viewer.screenSpaceEventHandler.removeInputAction(
    Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
  );

  return viewer;
}
