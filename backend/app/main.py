"""TerraSplat API server — Phase 1.

Endpoints:
  GET /api/health
  GET /api/flights[?lamin&lomin&lamax&lomax]  live OpenSky state vectors
                                              (bbox optional — omit for global)
  GET /api/flight/{icao24}[?callsign=]        aircraft record + route (adsbdb)
  POST /api/reconstruct                       start a reconstruction job (Phase 2)
  GET /api/jobs, /api/jobs/{id}               job list / job status+log
  GET /api/splats                             exported splat scenes on disk
  /api/tiles/**                               static 3D Tiles (splat tilesets)
  GET /api/geocode?q=                        Nominatim place search
"""

from dotenv import load_dotenv

load_dotenv()

from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import aircraft, geocode, jobs, opensky, pipeline

app = FastAPI(title="TerraSplat API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


# Exported splat tilesets, served straight from the job workspaces.
app.mount("/api/tiles", StaticFiles(directory=str(pipeline.JOBS_DIR)), name="tiles")


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "service": "terrasplat-api", "phase": 2}


@app.get("/api/flights")
async def flights(
    lamin: float | None = Query(default=None, ge=-90, le=90),
    lomin: float | None = Query(default=None, ge=-180, le=180),
    lamax: float | None = Query(default=None, ge=-90, le=90),
    lomax: float | None = Query(default=None, ge=-180, le=180),
) -> dict:
    bbox = (lamin, lomin, lamax, lomax)
    if any(v is None for v in bbox) and any(v is not None for v in bbox):
        raise HTTPException(400, "provide all four bbox params, or none for global")
    if lamin is not None:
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


@app.get("/api/flight/{icao24}")
async def flight_details(icao24: str, callsign: str | None = Query(default=None)) -> dict:
    if not (2 <= len(icao24) <= 6) or not all(c in "0123456789abcdefABCDEF" for c in icao24):
        raise HTTPException(400, "icao24 must be a hex transponder address")
    return await aircraft.get_details(icao24, callsign)


class ReconstructRequest(BaseModel):
    name: str = Field(default="Unnamed region", max_length=80)
    south: float = Field(ge=-90, le=90)
    west: float = Field(ge=-180, le=180)
    north: float = Field(ge=-90, le=90)
    east: float = Field(ge=-180, le=180)
    # Local folder of overlapping photos → real COLMAP/Brush pipeline.
    # Omitted → fast simulated run for exercising the UI.
    photos_dir: str | None = Field(default=None, max_length=500)


# A splat scene is a landmark-sized chunk, not a city. ~0.05° ≈ 5 km.
_MAX_REGION_SPAN_DEG = 0.05


@app.post("/api/reconstruct")
async def reconstruct(req: ReconstructRequest) -> dict:
    if req.south >= req.north or req.west >= req.east:
        raise HTTPException(400, "bounding box min must be < max")
    if req.north - req.south > _MAX_REGION_SPAN_DEG or req.east - req.west > _MAX_REGION_SPAN_DEG:
        raise HTTPException(
            400,
            f"region too large — keep each side under {_MAX_REGION_SPAN_DEG}° (~5 km); "
            "splat scenes reconstruct landmark-sized chunks",
        )
    if not (req.photos_dir and req.photos_dir.strip()):
        req.photos_dir = None  # blank → demo run, never "current directory"
    if req.photos_dir is not None:
        missing = pipeline.tools_available()
        if missing:
            raise HTTPException(503, missing)
        src = Path(req.photos_dir)
        if not src.is_dir():
            raise HTTPException(400, f"photo folder not found: {req.photos_dir}")
        count = sum(
            1 for p in src.iterdir() if p.suffix.lower() in pipeline.IMAGE_EXTENSIONS
        )
        if count < pipeline.MIN_PHOTOS:
            raise HTTPException(
                400,
                f"found {count} photos in {req.photos_dir} — structure-from-motion "
                f"needs at least {pipeline.MIN_PHOTOS} overlapping photos",
            )

    bbox = {"south": req.south, "west": req.west, "north": req.north, "east": req.east}
    return jobs.create_job(req.name, bbox, req.photos_dir).to_dict()


@app.get("/api/jobs")
async def job_list() -> list:
    return [job.to_dict() for job in jobs.list_jobs()]


@app.get("/api/jobs/{job_id}")
async def job_status(job_id: str) -> dict:
    job = jobs.get_job(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    return job.to_dict()


@app.get("/api/splats")
async def splats() -> list:
    return pipeline.list_splats()


@app.get("/api/geocode")
async def geocode_search(q: str = Query(min_length=2)) -> list:
    try:
        return await geocode.search(q)
    except httpx.HTTPError:
        raise HTTPException(502, "Nominatim unreachable")
