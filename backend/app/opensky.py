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
_CACHE_TTL_SECONDS = 10.0
_cache: dict[tuple, tuple[float, dict]] = {}

_token: str | None = None
_token_expires_at: float = 0.0

# OpenSky's state vector is a positional array; these are the fields we keep.
_STATE_FIELDS = {
    "icao24": 0,
    "callsign": 1,
    "origin_country": 2,
    "longitude": 5,
    "latitude": 6,
    "baro_altitude": 7,
    "on_ground": 8,
    "velocity": 9,
    "true_track": 10,
    "vertical_rate": 11,
    "geo_altitude": 13,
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
        flight = {name: state[idx] for name, idx in _STATE_FIELDS.items()}
        if flight["longitude"] is None or flight["latitude"] is None:
            continue
        if flight["callsign"]:
            flight["callsign"] = flight["callsign"].strip()
        flights.append(flight)
    return {"time": raw.get("time"), "count": len(flights), "flights": flights}


async def fetch_flights(
    lamin: float, lomin: float, lamax: float, lomax: float
) -> dict[str, Any]:
    """Fetch live state vectors for a bounding box, with a short TTL cache."""
    # Round the bbox so tiny camera moves hit the cache instead of the API.
    key = (round(lamin, 1), round(lomin, 1), round(lamax, 1), round(lomax, 1))
    now = time.monotonic()
    cached = _cache.get(key)
    if cached and cached[0] > now:
        return cached[1]

    async with httpx.AsyncClient(timeout=15.0) as client:
        headers = {}
        token = await _get_token(client)
        if token:
            headers["Authorization"] = f"Bearer {token}"
        resp = await client.get(
            STATES_URL,
            params={"lamin": key[0], "lomin": key[1], "lamax": key[2], "lomax": key[3]},
            headers=headers,
        )
        resp.raise_for_status()
        data = _parse_states(resp.json())

    _cache[key] = (now + _CACHE_TTL_SECONDS, data)
    # Keep the cache from growing without bound as users pan around.
    if len(_cache) > 256:
        for stale in [k for k, v in _cache.items() if v[0] <= now]:
            del _cache[stale]
    return data
