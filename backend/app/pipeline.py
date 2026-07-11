"""Phase 2 reconstruction pipeline: photo folder → trained splat (+ georef).

Stages (each a coroutine driving external tools in a per-job workspace):
  intake       copy/validate photos, harvest EXIF GPS
  sfm          COLMAP: features → matches → sparse model (camera poses)
  train        Brush: 3D Gaussian Splatting training → .ply splat
  georeference EXIF-GPS ↔ camera-center similarity transform (Umeyama)
  export       3D Tiles packaging — next milestone (needs Cesium ≥1.130)

Tooling note: the README lists nerfstudio/Splatfacto; on Windows that stack
needs the CUDA toolkit + MSVC to compile gsplat. Brush (Apache-2.0, wgpu)
ships a prebuilt binary, reads COLMAP datasets natively, and is built for
low-VRAM GPUs — the right trade for a 4 GB RTX 3050 dev machine.

Workspaces live outside OneDrive (LOCALAPPDATA) so sync never touches the
gigabytes of intermediates.
"""

import asyncio
import json
import math
import os
import re
import shutil
from pathlib import Path
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:  # circular-import guard: jobs.py imports this module
    from .jobs import Job

TOOLS_DIR = Path(os.environ["LOCALAPPDATA"]) / "TerraSplat" / "tools"
JOBS_DIR = Path(os.environ["LOCALAPPDATA"]) / "TerraSplat" / "jobs"
JOBS_DIR.mkdir(parents=True, exist_ok=True)  # mounted as static tiles route
COLMAP = TOOLS_DIR / "colmap" / "bin" / "colmap.exe"
BRUSH = TOOLS_DIR / "brush" / "brush_app.exe"

# ply → 3D Tiles (KHR_gaussian_splatting + SPZ), Apache-2.0, run via npx.
TILES_CONVERTER = "3dgs-ply-3dtiles-converter@0.5.13"

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png"}
MIN_PHOTOS = 20
MAX_PHOTOS = 300  # keeps SfM + 4 GB VRAM training tractable

# Tunable via .env for stronger machines.
TRAIN_STEPS = int(os.getenv("TERRASPLAT_TRAIN_STEPS", "8000"))
TRAIN_MAX_RESOLUTION = int(os.getenv("TERRASPLAT_TRAIN_MAX_RES", "1280"))

# Stage → share of overall progress.
_WEIGHTS = {"intake": 0.05, "sfm": 0.35, "train": 0.45, "georeference": 0.05, "export": 0.10}


def tools_available() -> str | None:
    """None when ready, else a human-readable description of what's missing."""
    missing = [str(p) for p in (COLMAP, BRUSH) if not p.exists()]
    return f"missing tools: {', '.join(missing)}" if missing else None


async def _run_cmd(
    job: "Job",
    stage: str,
    args: list[str] | str,
    log_file: Path,
    on_line: Callable[[str], None] | None = None,
) -> None:
    """Run a tool, streaming output to a per-stage log file (job.log stays a
    readable summary; the full firehose is on disk for debugging).

    A string command runs through the shell — needed for .cmd shims like npx,
    which Windows CreateProcess cannot exec directly."""
    if isinstance(args, str):
        proc = await asyncio.create_subprocess_shell(
            args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        cmdline = args
    else:
        proc = await asyncio.create_subprocess_exec(
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        cmdline = " ".join(args)
    tail: list[str] = []
    with open(log_file, "a", encoding="utf-8", errors="replace") as sink:
        sink.write(f"$ {cmdline}\n")
        assert proc.stdout is not None
        while line_bytes := await proc.stdout.readline():
            line = line_bytes.decode(errors="replace").rstrip()
            sink.write(line + "\n")
            tail.append(line)
            if len(tail) > 8:
                tail.pop(0)
            if on_line:
                on_line(line)
    code = await proc.wait()
    if code != 0:
        job.log.extend(f"[{stage}] {t}" for t in tail)
        tool = Path(cmdline.split()[0].strip('"')).name
        raise RuntimeError(f"{stage}: {tool} exited with code {code} (full log: {log_file})")


def _set_progress(job: "Job", stage: str, within: float) -> None:
    done = 0.0
    for name, weight in _WEIGHTS.items():
        if name == stage:
            job.progress = done + weight * max(0.0, min(within, 1.0))
            return
        done += weight
    job.progress = done


# --- stage: intake ---------------------------------------------------------

def _read_exif_gps(path: Path) -> tuple[float, float, float] | None:
    """(lat, lon, alt) from EXIF, or None. Pillow-based, tolerant of junk."""
    from PIL import ExifTags, Image

    try:
        with Image.open(path) as img:
            exif = img.getexif()
            gps = exif.get_ifd(ExifTags.IFD.GPSInfo)
    except Exception:
        return None
    if not gps:
        return None

    def to_deg(values, ref, negative_refs) -> float | None:
        try:
            deg = float(values[0]) + float(values[1]) / 60 + float(values[2]) / 3600
        except (TypeError, IndexError, ValueError, ZeroDivisionError):
            return None
        return -deg if ref in negative_refs else deg

    lat = to_deg(gps.get(2), gps.get(1), {"S"})
    lon = to_deg(gps.get(4), gps.get(3), {"W"})
    if lat is None or lon is None:
        return None
    try:
        alt = float(gps.get(6, 0)) * (-1 if gps.get(5) == b"\x01" else 1)
    except (TypeError, ValueError):
        alt = 0.0
    return (lat, lon, alt)


async def _stage_intake(job: "Job", workspace: Path) -> None:
    src = Path(job.photos_dir or "")
    images_dir = workspace / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    photos = sorted(
        p for p in src.iterdir() if p.suffix.lower() in IMAGE_EXTENSIONS
    )
    if len(photos) < MIN_PHOTOS:
        raise RuntimeError(
            f"intake: found {len(photos)} photos in {src} — need at least {MIN_PHOTOS} "
            "overlapping photos for structure-from-motion"
        )
    if len(photos) > MAX_PHOTOS:
        # Even sampling keeps coverage; wall-to-wall photo dumps get thinned.
        step = len(photos) / MAX_PHOTOS
        photos = [photos[int(i * step)] for i in range(MAX_PHOTOS)]
        job.log.append(f"[intake] thinned to {MAX_PHOTOS} evenly-sampled photos")

    gps: dict[str, tuple[float, float, float]] = {}
    for i, photo in enumerate(photos):
        shutil.copy2(photo, images_dir / photo.name)
        coords = await asyncio.to_thread(_read_exif_gps, photo)
        if coords:
            gps[photo.name] = coords
        if i % 25 == 0:
            _set_progress(job, "intake", i / len(photos))
            await asyncio.sleep(0)  # let status polls through

    (workspace / "gps.json").write_text(json.dumps(gps))
    job.log.append(
        f"[intake] {len(photos)} photos staged, {len(gps)} with EXIF GPS "
        f"({'enough to georeference' if len(gps) >= 3 else 'georeferencing will be skipped — need 3+'})"
    )


# --- stage: sfm (COLMAP) ---------------------------------------------------

async def _stage_sfm(job: "Job", workspace: Path) -> None:
    db = workspace / "database.db"
    images = workspace / "images"
    sparse = workspace / "sparse"
    sparse.mkdir(exist_ok=True)
    log = workspace / "logs" / "sfm.log"

    common = ["--database_path", str(db)]
    job.log.append("[sfm] COLMAP feature extraction (GPU SIFT)")
    await _run_cmd(job, "sfm", [
        str(COLMAP), "feature_extractor", *common,
        "--image_path", str(images),
        "--ImageReader.camera_model", "SIMPLE_RADIAL",
        "--ImageReader.single_camera", "1",
        # COLMAP 4.x name (3.x called it SiftExtraction.max_image_size)
        "--FeatureExtraction.max_image_size", "1600",
    ], log)
    _set_progress(job, "sfm", 0.35)

    job.log.append("[sfm] COLMAP exhaustive matching")
    await _run_cmd(job, "sfm", [str(COLMAP), "exhaustive_matcher", *common], log)
    _set_progress(job, "sfm", 0.6)

    job.log.append("[sfm] COLMAP mapping (pose estimation)")
    await _run_cmd(job, "sfm", [
        str(COLMAP), "mapper", *common,
        "--image_path", str(images),
        "--output_path", str(sparse),
    ], log)

    model = sparse / "0"
    if not model.exists():
        raise RuntimeError(
            "sfm: COLMAP could not reconstruct a model — the photos likely "
            "don't overlap enough or lack texture"
        )
    # TXT copy of the model for the georeference stage to parse.
    await _run_cmd(job, "sfm", [
        str(COLMAP), "model_converter",
        "--input_path", str(model),
        "--output_path", str(model),
        "--output_type", "TXT",
    ], log)
    _set_progress(job, "sfm", 1.0)
    job.log.append("[sfm] sparse model reconstructed")


# --- stage: train (Brush) --------------------------------------------------

async def _stage_train(job: "Job", workspace: Path) -> None:
    log = workspace / "logs" / "train.log"
    job.log.append(
        f"[train] Brush 3DGS training — {TRAIN_STEPS} steps at ≤{TRAIN_MAX_RESOLUTION}px"
    )
    step_re = re.compile(r"\b(\d+)\s*/\s*" + str(TRAIN_STEPS) + r"\b")

    def on_line(line: str) -> None:
        if m := step_re.search(line):
            _set_progress(job, "train", int(m.group(1)) / TRAIN_STEPS)

    await _run_cmd(job, "train", [
        str(BRUSH), str(workspace),
        "--total-steps", str(TRAIN_STEPS),
        "--max-resolution", str(TRAIN_MAX_RESOLUTION),
        "--export-every", str(TRAIN_STEPS),
        "--export-path", str(workspace),
        "--export-name", "splat.ply",
    ], log, on_line)

    ply = workspace / "splat.ply"
    if not ply.exists():
        raise RuntimeError(f"train: Brush finished but {ply} was not written (see {log})")
    _set_progress(job, "train", 1.0)
    job.log.append(f"[train] splat exported — {ply.stat().st_size / 1e6:.1f} MB")


# --- stage: georeference ---------------------------------------------------

_WGS84_A = 6378137.0
_WGS84_E2 = 6.69437999014e-3


def _geodetic_to_ecef(lat: float, lon: float, alt: float) -> tuple[float, float, float]:
    lat_r, lon_r = math.radians(lat), math.radians(lon)
    n = _WGS84_A / math.sqrt(1 - _WGS84_E2 * math.sin(lat_r) ** 2)
    return (
        (n + alt) * math.cos(lat_r) * math.cos(lon_r),
        (n + alt) * math.cos(lat_r) * math.sin(lon_r),
        (n * (1 - _WGS84_E2) + alt) * math.sin(lat_r),
    )


def _parse_camera_centers(images_txt: Path) -> dict[str, list[float]]:
    """COLMAP images.txt → {image name: camera center in model frame}."""
    import numpy as np

    centers: dict[str, list[float]] = {}
    for line in images_txt.read_text().splitlines():
        if line.startswith("#") or not line.strip():
            continue
        parts = line.split()
        # Pose lines have 10 fields: id, qw qx qy qz, tx ty tz, camera_id, name.
        # (They alternate with POINTS2D lines, which are much longer or empty.)
        if len(parts) != 10:
            continue
        qw, qx, qy, qz = map(float, parts[1:5])
        t = np.array(list(map(float, parts[5:8])))
        rot = np.array([
            [1 - 2 * (qy**2 + qz**2), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy)],
            [2 * (qx * qy + qw * qz), 1 - 2 * (qx**2 + qz**2), 2 * (qy * qz - qw * qx)],
            [2 * (qx * qz - qw * qy), 2 * (qy * qz + qw * qx), 1 - 2 * (qx**2 + qy**2)],
        ])
        centers[parts[9]] = (-rot.T @ t).tolist()
    return centers


async def _stage_georeference(job: "Job", workspace: Path) -> None:
    import numpy as np

    gps: dict = json.loads((workspace / "gps.json").read_text())
    centers = _parse_camera_centers(workspace / "sparse" / "0" / "images.txt")
    common = [name for name in centers if name in gps]

    if len(common) < 3:
        job.log.append(
            f"[georeference] only {len(common)} posed photos have GPS — skipping; "
            "the splat is viewable but not pinned to the globe yet"
        )
        (workspace / "transform.json").write_text(json.dumps({"georeferenced": False}))
        return

    src = np.array([centers[n] for n in common])                       # model frame
    dst = np.array([_geodetic_to_ecef(*gps[n]) for n in common])       # ECEF metres

    # Umeyama similarity transform (rotation R, scale s, translation t).
    mu_s, mu_d = src.mean(0), dst.mean(0)
    cov = (dst - mu_d).T @ (src - mu_s) / len(common)
    u, d, vt = np.linalg.svd(cov)
    sign = np.sign(np.linalg.det(u @ vt))
    s_diag = np.diag([1, 1, sign])
    scale = float(np.trace(np.diag(d) @ s_diag) / (src - mu_s).var(0).sum())
    rot = u @ s_diag @ vt
    trans = mu_d - scale * rot @ mu_s

    residual = float(
        np.linalg.norm(dst - (scale * (rot @ src.T).T + trans), axis=1).mean()
    )
    (workspace / "transform.json").write_text(json.dumps({
        "georeferenced": True,
        "scale": scale,
        "rotation": rot.tolist(),
        "translation": trans.tolist(),
        "gps_points": len(common),
        "mean_residual_m": residual,
    }))
    _set_progress(job, "georeference", 1.0)
    job.log.append(
        f"[georeference] pinned with {len(common)} GPS anchors — "
        f"mean residual {residual:.1f} m (phone GPS accuracy sets the floor)"
    )


# --- stage: export (3D Tiles) ----------------------------------------------

def _ecef_transform_column_major(transform: dict) -> list[float]:
    """transform.json (Umeyama s, R, t) → 3D Tiles root transform (column-major)."""
    s = transform["scale"]
    r = transform["rotation"]  # 3x3 row-major
    t = transform["translation"]
    return [
        s * r[0][0], s * r[1][0], s * r[2][0], 0.0,
        s * r[0][1], s * r[1][1], s * r[2][1], 0.0,
        s * r[0][2], s * r[1][2], s * r[2][2], 0.0,
        t[0], t[1], t[2], 1.0,
    ]


async def export_tiles(
    workspace: Path,
    name: str,
    bbox: dict[str, float],
    job: "Job",
) -> dict:
    """splat.ply → workspace/tiles/{tileset.json,*.glb} + meta.json.

    Georeferenced scenes get the full ECEF similarity transform. Scenes
    without GPS anchors are parked at the region's center at ellipsoid
    height with unit scale — a "preview placement" the meta flags honestly,
    since COLMAP's model scale is arbitrary without anchors.
    """
    ply = workspace / "splat.ply"
    tiles_dir = workspace / "tiles"
    if tiles_dir.exists():
        shutil.rmtree(tiles_dir)
    log = workspace / "logs" / "export.log"
    log.parent.mkdir(parents=True, exist_ok=True)

    transform = json.loads((workspace / "transform.json").read_text())
    georeferenced = transform.get("georeferenced", False)
    if georeferenced:
        matrix = ",".join(repr(v) for v in _ecef_transform_column_major(transform))
        placement = f'--transform "[{matrix}]"'
    else:
        lat = (bbox["south"] + bbox["north"]) / 2
        lon = (bbox["west"] + bbox["east"]) / 2
        placement = f'--coordinate "[{lat},{lon},0]"'

    await _run_cmd(
        job,
        "export",
        f'npx --yes {TILES_CONVERTER} "{ply}" "{tiles_dir}" {placement}',
        log,
    )

    tileset = tiles_dir / "tileset.json"
    if not tileset.exists():
        raise RuntimeError(f"export: converter produced no tileset.json (see {log})")

    meta = {
        "name": name,
        "bbox": bbox,
        "georeferenced": georeferenced,
        "center": {
            "lat": (bbox["south"] + bbox["north"]) / 2,
            "lon": (bbox["west"] + bbox["east"]) / 2,
        },
    }
    (workspace / "meta.json").write_text(json.dumps(meta))
    return meta


async def _stage_export(job: "Job", workspace: Path) -> None:
    job.log.append("[export] converting splat to 3D Tiles (KHR_gaussian_splatting + SPZ)")
    meta = await export_tiles(workspace, job.name, job.bbox, job)
    _set_progress(job, "export", 1.0)
    size = sum(f.stat().st_size for f in (workspace / "tiles").rglob("*") if f.is_file())
    placement = "georeferenced (ECEF)" if meta["georeferenced"] else "preview placement at region center"
    job.log.append(f"[export] tileset ready — {size / 1e6:.1f} MB, {placement}")


def list_splats() -> list[dict]:
    """All exported scenes on disk (survives backend restarts)."""
    splats = []
    for meta_file in JOBS_DIR.glob("*/meta.json"):
        if not (meta_file.parent / "tiles" / "tileset.json").exists():
            continue
        try:
            meta = json.loads(meta_file.read_text())
        except (ValueError, OSError):
            continue
        job_id = meta_file.parent.name
        splats.append({
            "id": job_id,
            "tileset_url": f"/api/tiles/{job_id}/tiles/tileset.json",
            # Raw splat for the immersive explorer (same static mount).
            "ply_url": f"/api/tiles/{job_id}/splat.ply",
            **meta,
        })
    return splats


# --- driver ------------------------------------------------------------

async def run(job: "Job") -> dict:
    missing = tools_available()
    if missing:
        raise RuntimeError(missing)

    workspace = JOBS_DIR / job.id
    (workspace / "logs").mkdir(parents=True, exist_ok=True)
    job.log.append(f"[workspace] {workspace}")

    stages = [
        ("intake", _stage_intake),
        ("sfm", _stage_sfm),
        ("train", _stage_train),
        ("georeference", _stage_georeference),
        ("export", _stage_export),
    ]
    for name, stage in stages:
        job.stage = name
        _set_progress(job, name, 0.0)
        await stage(job, workspace)

    transform = json.loads((workspace / "transform.json").read_text())
    return {
        "placeholder": False,
        "workspace": str(workspace),
        "ply": str(workspace / "splat.ply"),
        "georeferenced": transform.get("georeferenced", False),
        "tileset_url": f"/api/tiles/{job.id}/tiles/tileset.json",
        "center": {
            "lat": (job.bbox["south"] + job.bbox["north"]) / 2,
            "lon": (job.bbox["west"] + job.bbox["east"]) / 2,
        },
    }
