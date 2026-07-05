# TerraSplat 🌍

> An open-source **living Earth dashboard** — an interactive 3D globe with live flight radar, where you can select any region on Earth and have it reconstructed as a photorealistic, semantically-searchable 3D Gaussian Splat scene built from crowd-sourced internet imagery, streamed back onto the globe in place.

*Working name — subject to change.*

## What is this?

Think of it as the intersection of three things you've seen separately, unified into one system:

1. **Google Earth–style globe** you can spin, zoom, and search — but fully open source.
2. **Flightradar-style live air traffic** rendered directly on that globe.
3. **On-demand photorealistic 3D reconstruction**: lasso a region → the system harvests openly-licensed geo-tagged photos of it from the internet (Mapillary, Wikimedia Commons, Flickr-CC) → trains a 3D Gaussian Splatting scene → georeferences it → streams it back onto the globe as 3D Tiles. You can then *search inside the scene* ("show me the fire hydrants") thanks to language-embedded splatting.

Everything in the stack is open source or open data. See [docs/RESEARCH.md](docs/RESEARCH.md) for the full catalog of papers, tools, and APIs this project builds on.

## Core architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Browser (React + CesiumJS)                                  │
│  globe · search · flight layer · region-select · splat view  │
└──────────────────────────┬──────────────────────────────────┘
                           │ REST / WebSocket
┌──────────────────────────┴──────────────────────────────────┐
│  API server (FastAPI)                                        │
│  geocoding proxy · OpenSky proxy · reconstruction jobs       │
│  3D Tiles serving · coverage heatmaps                        │
└──────────────────────────┬──────────────────────────────────┘
                           │ job queue (Redis / Celery)
┌──────────────────────────┴──────────────────────────────────┐
│  GPU worker (async, long-running jobs)                       │
│  image harvest → SfM (COLMAP/GLOMAP)                         │
│  → splat training (nerfstudio / WildGaussians)               │
│  → semantic features (LangSplat)                             │
│  → georeference → 3D Tiles export                            │
└──────────────────────────┬──────────────────────────────────┘
                           │
     Object storage (splat tiles) · Postgres + PostGIS (jobs, regions, tags)
```

**Key insight that makes this coherent:** CesiumJS natively streams 3D Gaussian Splats via the **3D Tiles** open spec with level-of-detail. Reconstructed scenes don't live in a separate viewer — they sit georeferenced on the globe itself. 3D Tiles is the common interchange format across every layer.

## Roadmap

| Phase | Goal | Status |
|-------|------|--------|
| **1** | Interactive globe: CesiumJS + search + OpenSky live flight layer + polygon region-select tool | ✅ scaffolded |
| **2** | Manual reconstruction pipeline: photo folder in → georeferenced splat rendered on the globe. One photo-rich landmark as showcase | planned |
| **3** | Automated image harvesting (Mapillary / Wikimedia / Flickr-CC) + async job queue + per-region coverage heatmap | planned |
| **4** | Semantic layer: LangSplat open-vocabulary tagging, splat chunk registration & merging (Graph-GSReg-style), community photo uploads | planned |

## Known hard problems (planned around, not ignored)

- **GPU cost/time** — a quality splat takes 20 min–2 hrs per chunk on consumer hardware. Reconstruction is an async "baking" job with progress, never a real-time button. Feed-forward models (Wild3R / WildSplatter / VGGT family) provide an instant-but-rougher preview path.
- **Uneven photo coverage** — Times Square has 50k photos; a random suburb has 12. A coverage heatmap is shown *before* a user commits to reconstructing, and user photo uploads fill the gaps.
- **Georeferencing** — SfM outputs an arbitrary-scale local frame; snapping it to Earth-fixed (ECEF) coordinates requires GPS priors from image EXIF / Mapillary poses. Fiddly; budgeted for.
- **Licensing hygiene** — only openly-licensed sources are harvested (Mapillary CC-BY-SA, Wikimedia Commons, Flickr with CC filters). No scraping of closed platforms. This project stays completely honest about its data provenance.

## Stack summary

| Layer | Technology | License |
|-------|-----------|---------|
| Globe & rendering | [CesiumJS](https://github.com/CesiumGS/cesium) | Apache 2.0 |
| Flight data | [OpenSky Network API](https://openskynetwork.github.io/opensky-api/) | free non-commercial (OAuth2) |
| SfM / camera poses | COLMAP / GLOMAP | BSD |
| Splat training | [nerfstudio](https://docs.nerf.studio/) Splatfacto + [gsplat](https://github.com/nerfstudio-project/gsplat) | Apache 2.0 |
| In-the-wild robustness | [WildGaussians](https://github.com/jkulhanek/wild-gaussians/) | research code, MIT-style |
| Semantic tagging | LangSplat / Gaussian Grouping / OpenSplat3D | research code |
| Imagery sources | Mapillary, Wikimedia Commons, Flickr (CC) | CC-BY-SA / CC |
| Backend | FastAPI, Redis/Celery, Postgres + PostGIS | open source |

Full details, paper links, and rationale for every choice: **[docs/RESEARCH.md](docs/RESEARCH.md)**

## Getting started

Prerequisites: Node.js 20+, Python 3.11+. No credentials required to run — everything degrades gracefully (OSM tiles without a Cesium ion token, anonymous rate-limited OpenSky without an API client).

**Backend** (terminal 1):
```powershell
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
# optional: copy .env.example to .env and add OpenSky OAuth2 credentials
.venv\Scripts\uvicorn app.main:app --port 8000
```

**Frontend** (terminal 2):
```powershell
cd frontend
npm install
# optional: copy .env.example to .env and add a free Cesium ion token for world terrain
npm run dev
```

Open http://localhost:5173 — spin the globe, search a place, watch live aircraft (zoom in below ~40° viewport width), and draw a region with the **Select region** tool (click vertices, double-click to finish).

Optional free credentials for better data: [Cesium ion](https://ion.cesium.com/) (terrain), [OpenSky](https://opensky-network.org/) (higher flight-data rate limits), [Mapillary](https://www.mapillary.com/developer) (Phase 3).

## Contributing / philosophy

- **Open source all the way down.** Every dependency is open source or open data; every data source is openly licensed.
- **Credit the research.** This project stands on published work — each technique used is cited in [docs/RESEARCH.md](docs/RESEARCH.md) and linked from the code that implements it.
- **Honest about limits.** Reconstruction quality depends on photo coverage; the UI says so instead of pretending.
