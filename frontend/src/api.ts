export interface Flight {
  icao24: string;
  callsign: string | null;
  origin_country: string;
  longitude: number;
  latitude: number;
  baro_altitude: number | null;
  geo_altitude: number | null;
  on_ground: boolean;
  velocity: number | null;
  true_track: number | null;
  vertical_rate: number | null;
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

export async function fetchFlights(
  lamin: number,
  lomin: number,
  lamax: number,
  lomax: number,
): Promise<FlightsResponse> {
  const params = new URLSearchParams({
    lamin: lamin.toFixed(3),
    lomin: lomin.toFixed(3),
    lamax: lamax.toFixed(3),
    lomax: lomax.toFixed(3),
  });
  const resp = await fetch(`/api/flights?${params}`);
  if (!resp.ok) throw new Error(`flights: HTTP ${resp.status}`);
  return resp.json();
}

export async function geocode(query: string): Promise<GeocodeResult[]> {
  const resp = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
  if (!resp.ok) throw new Error(`geocode: HTTP ${resp.status}`);
  return resp.json();
}
