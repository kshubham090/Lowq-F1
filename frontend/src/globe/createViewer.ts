import * as Cesium from "cesium";

/**
 * Create the Cesium globe. With a Cesium ion token we get world terrain and
 * ion base imagery; without one we degrade gracefully to OpenStreetMap tiles
 * on the ellipsoid so the app runs with zero credentials.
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
  };

  if (ionToken) {
    Cesium.Ion.defaultAccessToken = ionToken;
    options.terrain = Cesium.Terrain.fromWorldTerrain();
  } else {
    options.baseLayer = new Cesium.ImageryLayer(
      new Cesium.OpenStreetMapImageryProvider({
        url: "https://tile.openstreetmap.org/",
      }),
    );
  }

  const viewer = new Cesium.Viewer(container, options);

  // Double-click is reserved for finishing a region selection, not
  // Cesium's default entity-tracking behavior.
  viewer.screenSpaceEventHandler.removeInputAction(
    Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK,
  );

  return viewer;
}
