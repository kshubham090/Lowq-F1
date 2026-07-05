# Research & Resources Guide

The living catalog of every paper, tool, API, and dataset TerraSplat builds on — with *why* each one was chosen and what its role is. Update this file whenever a new technique or resource enters the project.

Last reviewed: **2026-07-05**

---

## 1. Globe & Visualization Layer

### CesiumJS — the core globe engine
- **Repo:** https://github.com/CesiumGS/cesium (Apache 2.0)
- **Docs:** https://cesium.com/learn/cesiumjs-learn/
- **Why:** The de-facto open-source 3D geospatial engine: WGS84-accurate globe, terrain streaming, camera controls, entity API (needed for flights), polygon drawing primitives (needed for region select), and geocoding.
- **Critical capability:** CesiumJS streams **3D Gaussian Splats natively through the 3D Tiles spec** (glTF payload + spatial index) with level-of-detail — city scale down to sub-centimeter. This is what lets reconstructed splats live *on the globe* instead of in a separate viewer.

### 3D Tiles — the interchange format for everything
- **Spec:** https://github.com/CesiumGS/3d-tiles (OGC community standard)
- **Why:** One open format ties the whole system together: base terrain/buildings, streamed splats, and future vector layers (3D Tiles 2.0 adds large-scale heterogeneous vector data). Every pipeline output targets 3D Tiles.

### Base imagery / terrain options
| Option | License | Notes |
|--------|---------|-------|
| Cesium World Terrain + Bing/Sentinel imagery via Cesium ion | free tier | easiest start |
| Google Photorealistic 3D Tiles — https://cesium.com/learn/cesiumjs-learn/cesiumjs-photorealistic-3d-tiles/ | free tier, **not open data** | stunning base mesh; optional layer, never a hard dependency |
| OSM Buildings + open terrain | ODbL | the fully-open fallback |

### Geocoding / search
- **Nominatim (OpenStreetMap):** https://nominatim.org/ — open-source geocoding; self-hostable. Cesium ion geocoder as convenience alternative.

---

## 2. Live Flight Radar Layer

### OpenSky Network — primary flight data source
- **API docs:** https://openskynetwork.github.io/opensky-api/
- **REST reference:** https://openskynetwork.github.io/opensky-api/rest.html
- **License:** free for non-commercial & research use.
- **What it gives:** real-time aircraft state vectors — position, barometric altitude, velocity, heading, callsign — as JSON, queryable **by bounding box** (pull only the visible viewport; respect rate limits).
- **⚠️ Auth note (March 2026):** basic username/password auth was retired. Uses **OAuth2 client-credentials** — create an API client on your OpenSky account → exchange `client_id`/`client_secret` for a Bearer token.
- **Limits:** no commercial schedule data (delays, gates) — ADS-B-derived only. Anonymous access has low rate limits; registered access is much better.

### Reference implementations
- **react-flight-tracker:** https://github.com/xSNOWM4Nx/react-flight-tracker — React + TypeScript + OpenSky; good patterns for polling cadence and marker rendering (uses Mapbox; we swap in Cesium).
- **Streamlit flight tracker:** https://github.com/josericodata/FlightTrackingApp — simpler Python reference.

### Future/backup options
- Self-hosted ADS-B receiver feeding `readsb` + `tar1090` (own antenna, zero rate limits).
- adsb.lol / ADSB.fi — community aggregators with open APIs, as redundancy.

---

## 3. Reconstruction Pipeline (photos → 3D splat)

### 3.1 Structure-from-Motion (camera poses + sparse cloud)
- **COLMAP:** https://colmap.github.io/ (BSD) — the standard SfM pipeline: SIFT features → matching → sparse reconstruction → undistortion. The sparse points also **initialize the Gaussians** (much better convergence than random init).
- **GLOMAP:** https://github.com/colmap/glomap — COLMAP-compatible *global* SfM, dramatically faster on large unordered internet collections. Preferred for harvested imagery.
- **Historical context:** this is the modernized "Building Rome in a Day" (Agarwal et al., 2009) idea — city reconstruction from internet photo collections.

### 3.2 Splat training framework
- **nerfstudio:** https://docs.nerf.studio/ (Apache 2.0) — the most adopted open framework for NeRF + 3DGS; modular, plugin-friendly (our in-the-wild methods plug in as methods).
  - **Splatfacto method:** https://docs.nerf.studio/nerfology/methods/splat.html — its 3DGS implementation.
  - `ns-process-data` wraps the full COLMAP flow for casual inputs (video, phone captures) — useful for Phase 2's manual mode and user uploads.
- **gsplat:** https://github.com/nerfstudio-project/gsplat (Apache 2.0) — CUDA rasterization backend; also usable standalone for custom training loops.
- **Original 3DGS paper:** Kerbl et al., *3D Gaussian Splatting for Real-Time Radiance Field Rendering*, SIGGRAPH 2023 — https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/

### 3.3 In-the-wild robustness (the make-or-break piece for internet photos)
Plain 3DGS assumes consistent lighting and a static scene. Internet photos have neither — different times of day, weather, seasons, and tourists (transient occluders). These methods fix that:

| Method | Venue | Code | Key idea |
|--------|-------|------|----------|
| **WildGaussians** — https://github.com/jkulhanek/wild-gaussians/ | NeurIPS 2024 | ✅ released, nerfstudio-integrated | per-image appearance embeddings + DINO-based occluder handling; matches 3DGS render speed. **Our Phase 3 default.** |
| **Gaussian in the Wild (GS-W)** — https://arxiv.org/abs/2403.15704 | ECCV 2024 | ✅ | separated intrinsic vs. dynamic appearance features per Gaussian |
| **CSS: Crowd-Sourced Splatting** — https://arxiv.org/pdf/2409.08562 | arXiv 2024 | — | directly targets crowd-sourced imagery: missing poses, sparse views, inconsistent lighting |
| **NeRF-W** (Martin-Brualla et al., CVPR 2021) | CVPR 2021 | — | the ancestor of this whole line; useful background reading |

### 3.4 Feed-forward / instant reconstruction (preview path)
Skip SfM + per-scene optimization entirely — a network predicts splats directly from sparse images in seconds. Lower quality, but perfect for an "instant preview while the real bake runs" UX:
- **WildSplatter** — https://arxiv.org/pdf/2604.21182 — feed-forward 3DGS from unconstrained images, unknown cameras, appearance control.
- **Wild3R** — https://arxiv.org/pdf/2606.11894 — feed-forward 3DGS from unconstrained sparse photo collections.
- **VGGT / MASt3R / DUSt3R family** — https://github.com/facebookresearch/vggt — transformer-based pose+geometry from raw images; also usable as a COLMAP replacement for pose bootstrapping.

### 3.5 Large scenes: chunking, registration & merging
Big regions can't train as one splat — they're partitioned, trained in parallel, and merged. Merging is where artifacts (floaters, hollows, misalignment) appear:
- **Graph-GSReg** (ECCV 2026) — *Leveraging 3D Scene Graphs for Gaussian Splatting Registration*. Builds a 3D scene graph per 3DGS scene → reformulates registration as graph matching for globally consistent alignment → then **self-supervised test-time optimization** of the merged scene using the original renderable scenes as references (no ground truth needed). Exactly our chunk-merge problem. *Watch for code release; the LinkedIn announcement is the source as of 2026-07.*
- **CityGaussian** — https://github.com/Linketic/CityGaussian (ECCV 2024) — divide-and-conquer city-scale 3DGS training + LoD rendering. Practical stand-in until Graph-GSReg code drops.
- **Hierarchical 3DGS** (Inria, SIGGRAPH 2024) — https://repo-sam.inria.fr/fungraph/hierarchical-3d-gaussians/ — hierarchy-based chunked training/streaming of very large scenes.

### 3.6 Georeferencing splats
SfM output is an arbitrary-scale local frame; the globe needs Earth-fixed (ECEF/WGS84) placement:
- Use **GPS priors** from image EXIF and Mapillary's computed camera poses to solve the similarity transform (scale + rotation + translation) — COLMAP has model alignment tools (`model_aligner`) for exactly this.
- Export path: georeferenced splat → 3D Tiles tileset with proper transform. Tooling to evaluate when we get there: Cesium's splat-to-3D-Tiles pipeline (ion supports it; open CLI alternatives evolving fast — re-survey at Phase 2).

---

## 4. Semantic Layer (tagging & searching inside scenes)

The "click/search objects inside the splat" capability (the thing you saw in posts about tagging 3DGS environments):

| Method | What it enables | Link |
|--------|-----------------|------|
| **LangSplat** (CVPR 2024, highlight) | CLIP language features distilled into Gaussians → **open-vocabulary text query** ("fire hydrant") highlights matching 3D regions; ~100× faster than LERF | https://huggingface.co/papers/2312.16084 · https://github.com/minghanqin/LangSplat |
| **Gaussian Grouping** (ECCV 2024) | SAM-derived **identity embeddings per Gaussian** → click-to-segment any object instance; supports editing (delete/recolor objects) | https://github.com/lkeab/gaussian-grouping |
| **OpenSplat3D** (CVPR 2025 W) | open-vocabulary **instance** segmentation in 3DGS | https://arxiv.org/html/2506.07697 |
| **Gen-LangSplat** | generalized language splatting w/ pre-trained feature compression (no per-scene autoencoder) | https://arxiv.org/pdf/2510.22930 |

**Plan:** LangSplat-style features as an optional second training pass (Phase 4); tags stored in PostGIS keyed to (region, object id) so community tags persist across re-bakes.

---

## 5. Imagery Sources (the crowd-sourced fuel)

Only openly-licensed sources. Licensing hygiene is a core project value.

| Source | Scale | License | API |
|--------|-------|---------|-----|
| **Mapillary** | 2.4B+ street-level & 360° images, geotagged sequences **with computed camera poses** | CC-BY-SA | https://www.mapillary.com/developer — free, bbox queries |
| **Wikimedia Commons** | tens of millions of geotagged photos, dense at landmarks | CC / PD | geosearch via MediaWiki API |
| **Flickr** | huge historical archive at tourist sites | filter `license=` CC only | https://www.flickr.com/services/api/ — `flickr.photos.search` with bbox + license |
| **KartaView** | street-level imagery | CC-BY-SA | open API |
| **User uploads** | fills coverage gaps; the community moat | contributor-granted | ours (Phase 4) |

**Not used:** Google Street View, Instagram, or any closed platform — ToS-incompatible with reconstruction and against project principles.

**Coverage reality check:** photo density is wildly uneven (Times Square ≫ random suburb). Hence the **coverage heatmap** shown before a user commits to a reconstruction job — compute from cheap count queries against the APIs above.

---

## 6. Backend & Infrastructure

- **FastAPI** — API server: geocoding proxy, OpenSky proxy (keeps credentials server-side, caches state vectors), job submission, tile serving.
- **Redis + Celery** (or Dramatiq) — async GPU job queue; reconstruction is a long-running "bake" with progress events over WebSocket.
- **Postgres + PostGIS** — regions, job records, coverage stats, semantic tags (geo-indexed).
- **Object storage** (S3-compatible; MinIO for self-host) — splat tilesets, harvested-image cache.
- **GPU worker** — containerized CUDA env (COLMAP/GLOMAP + nerfstudio + gsplat). Local RTX-class GPU for dev; burst options: RunPod / Lambda / Vast.ai spot instances.

---

## 7. Comparable Projects & Prior Art (positioning)

- **Building Rome in a Day** (2009) — internet-photo city reconstruction; our conceptual ancestor.
- **Google Earth** — the interaction gold standard; closed data, closed pipeline. We're the open counterpart.
- **Flightradar24 / adsb.lol** — flight UX references; we embed the layer in a 3D world instead of a 2D map.
- **Cesium ion's splat streaming demos** — validate the splats-on-globe rendering path at scale.
- **The gap TerraSplat fills:** nobody has glued *globe + live layers + on-demand crowd-sourced splat reconstruction + semantic search* into one open dashboard. Each piece exists; the integration is the project.

---

## 8. Open Questions / To Re-survey

- [ ] Graph-GSReg code release — check the ECCV 2026 project page around the conference (Malmö, Sept 2026).
- [ ] Best open splat→3D Tiles converter at Phase 2 time (ecosystem moving fast; SPZ format adoption).
- [ ] OpenSky rate limits vs. our polling needs at real user counts; when to add adsb.lol redundancy.
- [ ] Feed-forward preview: WildSplatter vs. Wild3R vs. VGGT-based — benchmark on our harvested data when code is public.
- [ ] Nominatim self-host vs. hosted geocoder for search.
- [ ] Legal review of CC-BY-SA share-alike implications for *derived splats* (attribution manifest per tileset is the plan).

---

## Changelog

- **2026-07-05** — Initial version: ideation research consolidated (globe, flights, reconstruction, semantics, imagery, infra).
