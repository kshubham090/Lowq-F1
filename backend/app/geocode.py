"""Nominatim (OpenStreetMap) geocoding proxy.

Proxied server-side to honor Nominatim's usage policy (identifying
User-Agent, low request rate) and keep the frontend config-free.
https://operations.osmfoundation.org/policies/nominatim/
"""

import os
from typing import Any

import httpx

SEARCH_URL = "https://nominatim.openstreetmap.org/search"


async def search(query: str, limit: int = 5) -> list[dict[str, Any]]:
    user_agent = os.getenv("NOMINATIM_USER_AGENT", "TerraSplat/0.1 (dev)")
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            SEARCH_URL,
            params={"q": query, "format": "jsonv2", "limit": limit},
            headers={"User-Agent": user_agent},
        )
        resp.raise_for_status()
        results = resp.json()

    return [
        {
            "name": r.get("display_name"),
            "lat": float(r["lat"]),
            "lon": float(r["lon"]),
            "type": r.get("type"),
            # south, north, west, east — used by the frontend to fit the camera
            "boundingbox": [float(v) for v in r.get("boundingbox", [])],
        }
        for r in results
    ]
