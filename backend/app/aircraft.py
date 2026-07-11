"""Aircraft and route metadata via adsbdb.com (free, no API key).

https://www.adsbdb.com aggregates aircraft registration/type/operator data
and callsign -> route (origin/destination airport) mappings. This is what
turns a bare OpenSky state vector into a Flightradar-style detail card.
Records are near-static, so responses are cached for a day.
"""

import asyncio
import time
from typing import Any

import httpx

AIRCRAFT_URL = "https://api.adsbdb.com/v0/aircraft/{icao24}"
CALLSIGN_URL = "https://api.adsbdb.com/v0/callsign/{callsign}"

_TTL_SECONDS = 24 * 3600.0
_MAX_CACHE_ENTRIES = 8192

# Negative results are cached too — many GA aircraft have no route record,
# and re-asking on every click would hammer adsbdb for nothing.
_aircraft_cache: dict[str, tuple[float, Any]] = {}
_route_cache: dict[str, tuple[float, Any]] = {}


def _cache_get(cache: dict[str, tuple[float, Any]], key: str) -> tuple[float, Any] | None:
    hit = cache.get(key)
    if hit and hit[0] > time.monotonic():
        return hit
    return None


def _cache_put(cache: dict[str, tuple[float, Any]], key: str, value: Any) -> None:
    if len(cache) >= _MAX_CACHE_ENTRIES:
        cache.clear()
    cache[key] = (time.monotonic() + _TTL_SECONDS, value)


async def _fetch_response(client: httpx.AsyncClient, url: str) -> Any:
    """Return adsbdb's `response` payload, or None on any failure/404."""
    try:
        resp = await client.get(url)
        if resp.status_code == 200:
            return resp.json().get("response")
    except (httpx.HTTPError, ValueError):
        pass
    return None


async def get_details(icao24: str, callsign: str | None) -> dict[str, Any]:
    """Aircraft record + flight route for one aircraft, each best-effort."""
    icao24 = icao24.lower().strip()
    callsign = (callsign or "").strip().upper()

    aircraft_hit = _cache_get(_aircraft_cache, icao24)
    route_hit = _cache_get(_route_cache, callsign) if callsign else (0.0, None)

    if aircraft_hit is None or route_hit is None:
        async with httpx.AsyncClient(timeout=10.0) as client:
            tasks = {
                "aircraft": _fetch_response(client, AIRCRAFT_URL.format(icao24=icao24))
                if aircraft_hit is None
                else None,
                "route": _fetch_response(client, CALLSIGN_URL.format(callsign=callsign))
                if route_hit is None
                else None,
            }
            pending = {k: v for k, v in tasks.items() if v is not None}
            results = dict(zip(pending, await asyncio.gather(*pending.values())))

        if "aircraft" in results:
            raw = results["aircraft"]
            data = raw.get("aircraft") if isinstance(raw, dict) else None
            _cache_put(_aircraft_cache, icao24, data)
            aircraft_hit = (0.0, data)
        if "route" in results:
            raw = results["route"]
            data = raw.get("flightroute") if isinstance(raw, dict) else None
            _cache_put(_route_cache, callsign, data)
            route_hit = (0.0, data)

    return {"aircraft": aircraft_hit[1], "route": route_hit[1]}
