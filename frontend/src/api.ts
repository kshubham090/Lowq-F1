export interface Flight {
  icao24: string;
  callsign: string | null;
  origin_country: string;
  time_position: number | null;
  last_contact: number | null;
  longitude: number;
  latitude: number;
  baro_altitude: number | null;
  geo_altitude: number | null;
  on_ground: boolean;
  velocity: number | null;
  true_track: number | null;
  vertical_rate: number | null;
  squawk: string | null;
  position_source: number | null;
  category: number | null;
}

export interface FlightsResponse {
  time: number | null;
  count: number;
  flights: Flight[];
}

export interface GeocodeResult {
  name: string;
  lat: number;
  lon: number;
  type: string;
  /** south, north, west, east */
  boundingbox: number[];
}

export interface BBox {
  lamin: number;
  lomin: number;
  lamax: number;
  lomax: number;
}

/** Fetch live flights for a bounding box, or worldwide when bbox is omitted. */
export async function fetchFlights(bbox?: BBox): Promise<FlightsResponse> {
  let url = "/api/flights";
  if (bbox) {
    const params = new URLSearchParams({
      lamin: bbox.lamin.toFixed(3),
      lomin: bbox.lomin.toFixed(3),
      lamax: bbox.lamax.toFixed(3),
      lomax: bbox.lomax.toFixed(3),
    });
    url += `?${params}`;
  }
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`flights: HTTP ${resp.status}`);
  return resp.json();
}

/** Aircraft registration record + flight route, from the adsbdb proxy. */
export interface AirportInfo {
  name: string | null;
  icao_code: string | null;
  iata_code: string | null;
  municipality: string | null;
  country_name: string | null;
}

export interface FlightDetails {
  aircraft: {
    type: string | null;
    icao_type: string | null;
    manufacturer: string | null;
    registration: string | null;
    registered_owner: string | null;
    registered_owner_country_name: string | null;
    url_photo: string | null;
    url_photo_thumbnail: string | null;
  } | null;
  route: {
    airline: { name: string | null; icao: string | null; iata: string | null } | null;
    origin: AirportInfo | null;
    destination: AirportInfo | null;
  } | null;
}

export async function fetchFlightDetails(
  icao24: string,
  callsign?: string | null,
): Promise<FlightDetails> {
  let url = `/api/flight/${encodeURIComponent(icao24)}`;
  if (callsign) url += `?callsign=${encodeURIComponent(callsign)}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`flight details: HTTP ${resp.status}`);
  return resp.json();
}

/** Phase 2: async reconstruction ("baking") jobs. */
export interface ReconstructionJob {
  id: string;
  name: string;
  bbox: { south: number; west: number; north: number; east: number };
  status: "queued" | "running" | "done" | "failed";
  stage: string;
  progress: number;
  log: string[];
  error: string | null;
  created_at: number;
  result: {
    placeholder: boolean;
    center: { lat: number; lon: number };
    tileset_url?: string;
    georeferenced?: boolean;
  } | null;
}

export async function startReconstruction(
  name: string,
  bbox: { south: number; west: number; north: number; east: number },
  photosDir?: string,
): Promise<ReconstructionJob> {
  const resp = await fetch("/api/reconstruct", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, ...bbox, photos_dir: photosDir ?? null }),
  });
  if (!resp.ok) {
    const detail = (await resp.json().catch(() => null))?.detail;
    throw new Error(detail ?? `reconstruct: HTTP ${resp.status}`);
  }
  return resp.json();
}

export async function fetchJobs(): Promise<ReconstructionJob[]> {
  const resp = await fetch("/api/jobs");
  if (!resp.ok) throw new Error(`jobs: HTTP ${resp.status}`);
  return resp.json();
}

/** An exported splat scene, ready to stream onto the globe as 3D Tiles. */
export interface SplatInfo {
  id: string;
  name: string;
  tileset_url: string;
  ply_url: string;
  georeferenced: boolean;
  center: { lat: number; lon: number };
  bbox: { south: number; west: number; north: number; east: number };
}

export async function fetchSplats(): Promise<SplatInfo[]> {
  const resp = await fetch("/api/splats");
  if (!resp.ok) throw new Error(`splats: HTTP ${resp.status}`);
  return resp.json();
}

export async function geocode(query: string): Promise<GeocodeResult[]> {
  const resp = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
  if (!resp.ok) throw new Error(`geocode: HTTP ${resp.status}`);
  return resp.json();
}
