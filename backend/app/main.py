"""TerraSplat API server — Phase 1.

Endpoints:
  GET /api/health
  GET /api/flights?lamin&lomin&lamax&lomax   live OpenSky state vectors
  GET /api/geocode?q=                        Nominatim place search
"""

from dotenv import load_dotenv

load_dotenv()

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from . import geocode, opensky

app = FastAPI(title="TerraSplat API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "service": "terrasplat-api", "phase": 1}


@app.get("/api/flights")
async def flights(
    lamin: float = Query(ge=-90, le=90),
    lomin: float = Query(ge=-180, le=180),
    lamax: float = Query(ge=-90, le=90),
    lomax: float = Query(ge=-180, le=180),
) -> dict:
    if lamin >= lamax or lomin >= lomax:
        raise HTTPException(400, "bounding box min must be < max")
    try:
        return await opensky.fetch_flights(lamin, lomin, lamax, lomax)
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 429:
            raise HTTPException(429, "OpenSky rate limit reached — slow down polling")
        raise HTTPException(502, f"OpenSky error: {exc.response.status_code}")
    except httpx.HTTPError:
        raise HTTPException(502, "OpenSky unreachable")


@app.get("/api/geocode")
async def geocode_search(q: str = Query(min_length=2)) -> list:
    try:
        return await geocode.search(q)
    except httpx.HTTPError:
        raise HTTPException(502, "Nominatim unreachable")
