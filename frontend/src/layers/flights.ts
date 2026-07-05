import * as Cesium from "cesium";
import { fetchFlights, type Flight } from "../api";

export type FlightLayerStatus =
  | { state: "ok"; count: number }
  | { state: "zoom-in" }
  | { state: "error"; message: string };

/** Viewports wider than this (degrees) skip fetching to respect OpenSky limits. */
const MAX_VIEW_WIDTH_DEG = 40;
const POLL_INTERVAL_MS = 10_000;

/** Color flights by altitude: amber near the ground up to cyan at cruise. */
function altitudeColor(altitude: number | null): Cesium.Color {
  if (altitude == null) return Cesium.Color.GRAY;
  const t = Cesium.Math.clamp(altitude / 12_000, 0, 1);
  return Cesium.Color.fromHsl(0.08 + 0.42 * t, 0.95, 0.55);
}

/**
 * Live air-traffic layer: polls the backend OpenSky proxy for the current
 * viewport and mirrors the result into a Cesium data source keyed by icao24.
 */
export class FlightLayer {
  private dataSource = new Cesium.CustomDataSource("flights");
  private timer: number | undefined;
  private inFlight = false;

  constructor(
    private viewer: Cesium.Viewer,
    private onStatus: (status: FlightLayerStatus) => void,
  ) {
    viewer.dataSources.add(this.dataSource);
  }

  start(): void {
    void this.tick();
    this.timer = window.setInterval(() => void this.tick(), POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
    this.dataSource.entities.removeAll();
  }

  private async tick(): Promise<void> {
    if (this.inFlight) return;

    const rect = this.viewer.camera.computeViewRectangle();
    if (!rect) return;

    const west = Cesium.Math.toDegrees(rect.west);
    const south = Cesium.Math.toDegrees(rect.south);
    const east = Cesium.Math.toDegrees(rect.east);
    const north = Cesium.Math.toDegrees(rect.north);

    if (east - west > MAX_VIEW_WIDTH_DEG || east < west) {
      this.dataSource.entities.removeAll();
      this.onStatus({ state: "zoom-in" });
      return;
    }

    this.inFlight = true;
    try {
      const data = await fetchFlights(south, west, north, east);
      this.sync(data.flights);
      this.onStatus({ state: "ok", count: data.count });
    } catch (err) {
      this.onStatus({ state: "error", message: (err as Error).message });
    } finally {
      this.inFlight = false;
    }
  }

  private sync(flights: Flight[]): void {
    const seen = new Set<string>();

    for (const flight of flights) {
      seen.add(flight.icao24);
      const altitude = flight.geo_altitude ?? flight.baro_altitude ?? 0;
      const position = Cesium.Cartesian3.fromDegrees(
        flight.longitude,
        flight.latitude,
        Math.max(altitude, 0),
      );
      const color = altitudeColor(flight.geo_altitude ?? flight.baro_altitude);

      const existing = this.dataSource.entities.getById(flight.icao24);
      if (existing) {
        existing.position = new Cesium.ConstantPositionProperty(position);
        if (existing.point) existing.point.color = new Cesium.ConstantProperty(color);
        continue;
      }

      this.dataSource.entities.add({
        id: flight.icao24,
        position,
        point: {
          pixelSize: 6,
          color,
          outlineColor: Cesium.Color.BLACK.withAlpha(0.6),
          outlineWidth: 1,
        },
        label: {
          text: flight.callsign ?? flight.icao24,
          font: "12px sans-serif",
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: Cesium.Color.BLACK.withAlpha(0.55),
          pixelOffset: new Cesium.Cartesian2(0, -16),
          // Only label flights when reasonably zoomed in, to avoid clutter.
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 250_000),
        },
        description: [
          `<table class="cesium-infoBox-defaultTable">`,
          `<tr><td>Callsign</td><td>${flight.callsign ?? "—"}</td></tr>`,
          `<tr><td>Country</td><td>${flight.origin_country}</td></tr>`,
          `<tr><td>Altitude</td><td>${altitude ? `${Math.round(altitude)} m` : "—"}</td></tr>`,
          `<tr><td>Speed</td><td>${flight.velocity ? `${Math.round(flight.velocity * 3.6)} km/h` : "—"}</td></tr>`,
          `<tr><td>Heading</td><td>${flight.true_track ? `${Math.round(flight.true_track)}°` : "—"}</td></tr>`,
          `</table>`,
        ].join(""),
      });
    }

    // Drop aircraft that left the viewport or stopped reporting.
    for (const entity of [...this.dataSource.entities.values]) {
      if (!seen.has(entity.id)) this.dataSource.entities.remove(entity);
    }
  }
}
