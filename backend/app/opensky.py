"""OpenSky Network client: OAuth2 client-credentials with anonymous fallback.

API reference: https://openskynetwork.github.io/opensky-api/rest.html
OpenSky retired basic auth in March 2026 — credentials mean an OAuth2 API
client (client_id/client_secret) created in the user's OpenSky account.
"""

import os
import time
from typing import Any

import httpx

TOKEN_URL = (
    "https://auth.opensky-network.org/auth/realms/opensky-network"
    "/protocol/openid-connect/token"
)
STATES_URL = "https://opensky-network.org/api/states/all"

# One shared cache: viewport queries from all clients reuse recent results.
# Global (no-bbox) queries cost 4x rate-limit credits, so they cache longer.
_CACHE_TTL_SECONDS = 10.0
_GLOBAL_CACHE_TTL_SECONDS = 30.0
_cache: dict[tuple, tuple[float, dict]] = {}
_GLOBAL_KEY = ("global",)

_token: str | None = None
_token_expires_at: float = 0.0

# OpenSky's state vector is a positional array; these are the fields we keep.
# `category` (17) is only present when the request passes extended=true.
_STATE_FIELDS = {
    "icao24": 0,
    "callsign": 1,
    "origin_country": 2,
    "time_position": 3,
    "last_contact": 4,
    "longitude": 5,
    "latitude": 6,
    "baro_altitude": 7,
    "on_ground": 8,
    "velocity": 9,
    "true_track": 10,
    "vertical_rate": 11,
    "geo_altitude": 13,
    "squawk": 14,
    "position_source": 16,
    "category": 17,
}


async def _get_token(client: httpx.AsyncClient) -> str | None:
    """Return a bearer token, refreshing if expired. None when unconfigured."""
    global _token, _token_expires_at

    client_id = os.getenv("OPENSKY_CLIENT_ID")
    client_secret = os.getenv("OPENSKY_CLIENT_SECRET")
    if not client_id or not client_secret:
        return None

    if _token and time.monotonic() < _token_expires_at:
        return _token

    resp = await client.post(
        TOKEN_URL,
        data={
            "grant_type": "client_credentials",
            "client_id": client_id,
            "client_secret": client_secret,
        },
    )
    resp.raise_for_status()
    payload = resp.json()
    _token = payload["access_token"]
    # Refresh 60s early so an in-flight request never carries a stale token.
    _token_expires_at = time.monotonic() + payload.get("expires_in", 1800) - 60
    return _token


def _parse_states(raw: dict[str, Any]) -> dict[str, Any]:
    flights = []
    for state in raw.get("states") or []:
        # Guard the index: rows without ADS-B category data can be shorter.
        flight = {
            name: (state[idx] if idx < len(state) else None)
            for name, idx in _STATE_FIELDS.items()
        }
        if flight["longitude"] is None or flight["latitude"] is None:
            continue
        if flight["callsign"]:
            flight["callsign"] = flight["callsign"].strip()
        flights.append(flight)
    return {"time": raw.get("time"), "count": len(flights), "flights": flights}


async def fetch_flights(
    lamin: float | None = None,
    lomin: float | None = None,
    lamax: float | None = None,
    lomax: float | None = None,
) -> dict[str, Any]:
    """Fetch live state vectors, globally or for a bounding box, with a TTL cache.

    Pass no bbox for every aircraft OpenSky currently tracks (~8-12k). Global
    results are cached longer and, because they are expensive, a stale global
    snapshot is served if OpenSky errors rather than failing the request.
    """
    is_global = lamin is None
    if is_global:
        key = _GLOBAL_KEY
        params: dict[str, Any] = {}
        ttl = _GLOBAL_CACHE_TTL_SECONDS
    else:
        # Round the bbox so tiny camera moves hit the cache instead of the API.
        key = (round(lamin, 1), round(lomin, 1), round(lamax, 1), round(lomax, 1))
        params = {"lamin": key[0], "lomin": key[1], "lamax": key[2], "lomax": key[3]}
        ttl = _CACHE_TTL_SECONDS
    params["extended"] = "true"  # include the aircraft-category field

    now = time.monotonic()
    cached = _cache.get(key)
    if cached and cached[0] > now:
        return cached[1]

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            headers = {}
            token = await _get_token(client)
            if token:
                headers["Authorization"] = f"Bearer {token}"
            resp = await client.get(STATES_URL, params=params, headers=headers)
            resp.raise_for_status()
            data = _parse_states(resp.json())
    except httpx.HTTPError:
        if is_global and cached:
            # Rate-limited or unreachable: an aging global picture beats none.
            _cache[key] = (now + ttl, cached[1])
            return cached[1]
        raise

    _cache[key] = (now + ttl, data)
    # Keep the cache from growing without bound as users pan around.
    if len(_cache) > 256:
        for stale in [k for k, v in _cache.items() if v[0] <= now]:
            del _cache[stale]
    return data
