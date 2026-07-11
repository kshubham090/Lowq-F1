import * as Cesium from "cesium";
import {
  fetchFlightDetails,
  fetchFlights,
  type Flight,
  type FlightDetails,
} from "../api";

export type FlightLayerStatus =
  | { state: "ok"; count: number; scope: "view" | "global" }
  | { state: "rate-limited" }
  | { state: "error"; message: string };

/**
 * Viewports wider than this (degrees) switch from per-viewport queries to one
 * global query for all tracked aircraft (cached server-side, refreshed slower
 * because a global OpenSky call costs 4x rate-limit credits).
 */
const MAX_VIEW_WIDTH_DEG = 40;
const POLL_INTERVAL_MS = 10_000;
const GLOBAL_REFRESH_MS = 30_000;
/** After a 429, stop asking for a while — hammering won't refill the quota. */
const RATE_LIMIT_BACKOFF_MS = 120_000;

/** Color flights by altitude: amber near the ground up to cyan at cruise. */
function altitudeColor(altitude: number | null): Cesium.Color {
  if (altitude == null) return Cesium.Color.GRAY;
  const t = Cesium.Math.clamp(altitude / 12_000, 0, 1);
  return Cesium.Color.fromHsl(0.08 + 0.42 * t, 0.95, 0.55);
}

/**
 * Top-view airplane glyph pointing north, drawn white so the billboard's
 * `color` can tint it by altitude.
 */
const PLANE_ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
      `<path fill="#fff" stroke="rgba(0,0,0,0.55)" stroke-width="1" d="` +
      `M16 1.5 C17.2 1.5 18 3.4 18 5.5 L18 11.5 L30 19 L30 22 L18 17.5 ` +
      `L18 25 L21.5 27.5 L21.5 30 L16 28.2 L10.5 30 L10.5 27.5 L14 25 ` +
      `L14 17.5 L2 22 L2 19 L14 11.5 L14 5.5 C14 3.4 14.8 1.5 16 1.5 Z"/>` +
      `</svg>`,
  );

/** Billboard rotation: heading is degrees clockwise from north, Cesium rotates counterclockwise. */
function headingRotation(trueTrack: number | null): number {
  return -Cesium.Math.toRadians(trueTrack ?? 0);
}

/** ADS-B emitter categories, indexed by OpenSky's `category` field. */
const CATEGORY_LABELS = [
  "No information",
  "No ADS-B category",
  "Light (< 15 500 lbs)",
  "Small (15 500–75 000 lbs)",
  "Large (75 000–300 000 lbs)",
  "High-vortex large (e.g. B-757)",
  "Heavy (> 300 000 lbs)",
  "High performance",
  "Rotorcraft",
  "Glider / sailplane",
  "Lighter-than-air",
  "Parachutist / skydiver",
  "Ultralight / paraglider",
  "Reserved",
  "UAV / drone",
  "Space vehicle",
  "Emergency vehicle (surface)",
  "Service vehicle (surface)",
  "Point obstacle",
  "Cluster obstacle",
  "Line obstacle",
];

const POSITION_SOURCES = ["ADS-B", "ASTERIX", "MLAT", "FLARM"];

const row = (label: string, value: string) =>
  `<tr><td>${label}</td><td>${value}</td></tr>`;

function fmtAltitude(meters: number | null): string {
  if (meters == null) return "—";
  const ft = Math.round(meters * 3.28084);
  return `${Math.round(meters).toLocaleString()} m (${ft.toLocaleString()} ft)`;
}

function fmtSpeed(ms: number | null): string {
  if (ms == null) return "—";
  return `${Math.round(ms * 3.6)} km/h (${Math.round(ms * 1.94384)} kt)`;
}

function fmtVerticalRate(ms: number | null): string {
  if (ms == null) return "—";
  if (ms === 0) return "level";
  const fpm = Math.abs(Math.round(ms * 196.85));
  return `${ms > 0 ? "▲ climbing" : "▼ descending"} ${fpm.toLocaleString()} ft/min`;
}

function fmtUnixTime(unix: number | null): string {
  if (!unix) return "—";
  return `${new Date(unix * 1000).toLocaleTimeString()} (local)`;
}

/** Everything OpenSky knows about a flight, as info-box table rows. */
function baseDescription(f: Flight): string {
  const rows = [
    row("Callsign", f.callsign ?? "—"),
    row("ICAO 24-bit address", f.icao24.toUpperCase()),
    row("Registered country", f.origin_country),
    row("Status", f.on_ground ? "on ground" : "airborne"),
    row("Position", `${f.latitude.toFixed(4)}°, ${f.longitude.toFixed(4)}°`),
    row("Barometric altitude", fmtAltitude(f.baro_altitude)),
    row("GPS altitude", fmtAltitude(f.geo_altitude)),
    row("Ground speed", fmtSpeed(f.velocity)),
    row("Vertical rate", fmtVerticalRate(f.vertical_rate)),
    row("Heading", f.true_track != null ? `${Math.round(f.true_track)}°` : "—"),
    row("Squawk", f.squawk ?? "—"),
    row("Aircraft category", CATEGORY_LABELS[f.category ?? 0] ?? "—"),
    row(
      "Position source",
      f.position_source != null ? POSITION_SOURCES[f.position_source] ?? "—" : "—",
    ),
    row("Position updated", fmtUnixTime(f.time_position)),
    row("Last contact", fmtUnixTime(f.last_contact)),
  ];
  return `<table class="cesium-infoBox-defaultTable">${rows.join("")}</table>`;
}

interface DetailCard {
  photo: string;
  table: string;
}

const DETAIL_PENDING: DetailCard = {
  photo: "",
  table: `<p style="opacity:.7">Fetching aircraft &amp; route details…</p>`,
};

/** Registration/type/operator + origin→destination, from adsbdb. */
function buildDetailCard(d: FlightDetails): DetailCard {
  const rows: string[] = [];

  if (d.route?.airline?.name) {
    const codes = [d.route.airline.iata, d.route.airline.icao].filter(Boolean).join(" / ");
    rows.push(row("Airline", codes ? `${d.route.airline.name} (${codes})` : d.route.airline.name));
  }
  const fmtAirport = (a: NonNullable<FlightDetails["route"]>["origin"]): string => {
    if (!a) return "—";
    const code = a.iata_code || a.icao_code;
    const place = [a.municipality, a.country_name].filter(Boolean).join(", ");
    return `${a.name ?? "?"}${code ? ` (${code})` : ""}${place ? `<br/><small>${place}</small>` : ""}`;
  };
  if (d.route?.origin || d.route?.destination) {
    rows.push(row("From", fmtAirport(d.route?.origin ?? null)));
    rows.push(row("To", fmtAirport(d.route?.destination ?? null)));
  }
  if (d.aircraft) {
    rows.push(row("Aircraft", d.aircraft.type ?? d.aircraft.icao_type ?? "—"));
    rows.push(row("Manufacturer", d.aircraft.manufacturer ?? "—"));
    rows.push(row("Registration", d.aircraft.registration ?? "—"));
    rows.push(row("Operator", d.aircraft.registered_owner ?? "—"));
  }

  return {
    photo: d.aircraft?.url_photo_thumbnail
      ? `<img src="${d.aircraft.url_photo_thumbnail}" alt="aircraft photo"
           style="width:100%;border-radius:4px;margin-bottom:6px"/>`
      : "",
    table: rows.length
      ? `<h3 style="margin:8px 0 2px">Flight &amp; aircraft</h3>` +
        `<table class="cesium-infoBox-defaultTable">${rows.join("")}</table>`
      : `<p style="opacity:.7">No registration/route record for this aircraft.</p>`,
  };
}

/**
 * Live air-traffic layer: polls the backend OpenSky proxy for the current
 * viewport and mirrors the result into a Cesium data source keyed by icao24.
 */
export class FlightLayer {
  private dataSource = new Cesium.CustomDataSource("flights");
  private timer: number | undefined;
  private inFlight = false;
  private lastGlobalSync = 0;
  private rateLimitedUntil = 0;
  /** Latest state vector per icao24, for composing descriptions. */
  private latest = new Map<string, Flight>();
  /** adsbdb detail cards per icao24; survives panning so we ask once per aircraft. */
  private details = new Map<string, DetailCard>();

  constructor(
    private viewer: Cesium.Viewer,
    private onStatus: (status: FlightLayerStatus) => void,
  ) {
    viewer.dataSources.add(this.dataSource);
    // Clicking an aircraft lazily enriches it with registration, operator,
    // route and photo — Flightradar-style — instead of paying that cost for
    // every plane on the globe.
    viewer.selectedEntityChanged.addEventListener((entity?: Cesium.Entity) => {
      if (entity && this.dataSource.entities.contains(entity)) {
        void this.loadDetails(entity.id);
      }
    });
  }

  start(): void {
    if (this.timer !== undefined) return;
    void this.tick();
    this.timer = window.setInterval(() => void this.tick(), POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
    this.lastGlobalSync = 0; // re-enabling the layer should fetch immediately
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

    // Wide view (or one crossing the antimeridian): show every aircraft on
    // Earth. The server caches the global snapshot, so skip ticks that would
    // just re-sync identical data.
    const global = east - west > MAX_VIEW_WIDTH_DEG || east < west;
    if (global && Date.now() - this.lastGlobalSync < GLOBAL_REFRESH_MS) return;
    if (Date.now() < this.rateLimitedUntil) return;

    this.inFlight = true;
    try {
      const data = await fetchFlights(
        global ? undefined : { lamin: south, lomin: west, lamax: north, lomax: east },
      );
      this.sync(data.flights);
      if (global) this.lastGlobalSync = Date.now();
      else this.lastGlobalSync = 0;
      this.onStatus({ state: "ok", count: data.count, scope: global ? "global" : "view" });
    } catch (err) {
      const message = (err as Error).message;
      if (message.includes("429")) {
        this.rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
        this.onStatus({ state: "rate-limited" });
      } else {
        this.onStatus({ state: "error", message });
      }
    } finally {
      this.inFlight = false;
    }
  }

  /** Full info-box HTML: live state + whatever detail card we have so far. */
  private composeDescription(flight: Flight): string {
    const card = this.details.get(flight.icao24);
    return (card?.photo ?? "") + baseDescription(flight) + (card?.table ?? "");
  }

  private async loadDetails(icao24: string): Promise<void> {
    if (this.details.has(icao24)) return;
    this.details.set(icao24, DETAIL_PENDING);
    this.refreshDescription(icao24);
    try {
      const details = await fetchFlightDetails(icao24, this.latest.get(icao24)?.callsign);
      this.details.set(icao24, buildDetailCard(details));
    } catch {
      this.details.delete(icao24); // transient failure — retry on next click
    }
    this.refreshDescription(icao24);
  }

  private refreshDescription(icao24: string): void {
    const flight = this.latest.get(icao24);
    const entity = this.dataSource.entities.getById(icao24);
    if (flight && entity) {
      entity.description = new Cesium.ConstantProperty(this.composeDescription(flight));
    }
  }

  private sync(flights: Flight[]): void {
    const seen = new Set<string>();

    for (const flight of flights) {
      seen.add(flight.icao24);
      this.latest.set(flight.icao24, flight);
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
        existing.description = new Cesium.ConstantProperty(
          this.composeDescription(flight),
        );
        if (existing.billboard) {
          existing.billboard.color = new Cesium.ConstantProperty(color);
          existing.billboard.rotation = new Cesium.ConstantProperty(
            headingRotation(flight.true_track),
          );
        }
        continue;
      }

      this.dataSource.entities.add({
        id: flight.icao24,
        name: flight.callsign || flight.icao24.toUpperCase(),
        position,
        billboard: {
          image: PLANE_ICON,
          width: 22,
          height: 22,
          color,
          rotation: headingRotation(flight.true_track),
          // Keep the nose pointing at geographic north even when the camera
          // rotates, so headings stay truthful.
          alignedAxis: Cesium.Cartesian3.UNIT_Z,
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
        description: this.composeDescription(flight),
      });
    }

    // Drop aircraft that left the viewport or stopped reporting.
    for (const entity of [...this.dataSource.entities.values]) {
      if (!seen.has(entity.id)) {
        this.dataSource.entities.remove(entity);
        this.latest.delete(entity.id);
      }
    }
  }
}
