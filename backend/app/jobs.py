"""In-process reconstruction job manager — Phase 2 scaffold.

A reconstruction is an async "baking" job: queued → running through named
pipeline stages → done/failed, with progress and a log the frontend polls.
The in-memory store is deliberate for the single-user dev server; it swaps
for Redis/Postgres + an out-of-process GPU worker in Phase 3.

Jobs with a photo folder run the real pipeline (pipeline.py: COLMAP → Brush
→ georeference). Jobs without one run simulated stages, so the lifecycle can
be exercised end-to-end with no photos and no GPU time.
"""

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from . import pipeline

# (stage id, simulated seconds, log note)
_SCAFFOLD_STAGES = [
    ("harvest", 3, "placeholder — Phase 2 uses a local photo folder, Phase 3 harvests Mapillary/Wikimedia"),
    ("sfm", 5, "placeholder — COLMAP camera-pose estimation lands here"),
    ("train", 6, "placeholder — gsplat/Splatfacto Gaussian training lands here"),
    ("georeference", 2, "placeholder — EXIF-GPS similarity transform to ECEF lands here"),
    ("export", 2, "placeholder — 3D Tiles packaging lands here"),
]


@dataclass
class Job:
    id: str
    name: str
    bbox: dict[str, float]  # south / west / north / east, degrees
    photos_dir: str | None = None  # real pipeline when set, demo run when not
    status: str = "queued"  # queued | running | done | failed
    stage: str = ""
    progress: float = 0.0  # 0..1 across the whole pipeline
    log: list[str] = field(default_factory=list)
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    result: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "bbox": self.bbox,
            "status": self.status,
            "stage": self.stage,
            "progress": round(self.progress, 3),
            "log": self.log,
            "error": self.error,
            "created_at": self.created_at,
            "result": self.result,
        }


_jobs: dict[str, Job] = {}


def get_job(job_id: str) -> Job | None:
    return _jobs.get(job_id)


def list_jobs() -> list[Job]:
    return sorted(_jobs.values(), key=lambda j: j.created_at, reverse=True)


async def _run_demo(job: Job) -> dict[str, Any]:
    total = sum(seconds for _, seconds, _ in _SCAFFOLD_STAGES)
    elapsed = 0.0
    for stage, seconds, note in _SCAFFOLD_STAGES:
        job.stage = stage
        job.log.append(f"[{stage}] {note}")
        ticks = max(int(seconds * 4), 1)
        for tick in range(ticks):
            await asyncio.sleep(seconds / ticks)
            job.progress = (elapsed + seconds * (tick + 1) / ticks) / total
        elapsed += seconds
    job.log.append("[done] demo pipeline complete — placeholder marker returned")
    return {
        "placeholder": True,
        "center": {
            "lat": (job.bbox["south"] + job.bbox["north"]) / 2,
            "lon": (job.bbox["west"] + job.bbox["east"]) / 2,
        },
    }


async def _run(job: Job) -> None:
    job.status = "running"
    try:
        job.result = await (pipeline.run(job) if job.photos_dir else _run_demo(job))
        job.status = "done"
        job.stage = ""
        job.progress = 1.0
    except Exception as exc:  # keep the job inspectable instead of vanishing
        job.status = "failed"
        job.error = str(exc)
        job.log.append(f"[failed] {exc}")


def create_job(name: str, bbox: dict[str, float], photos_dir: str | None = None) -> Job:
    job = Job(id=uuid.uuid4().hex[:12], name=name, bbox=bbox, photos_dir=photos_dir)
    _jobs[job.id] = job
    asyncio.get_running_loop().create_task(_run(job))
    return job
