import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { createViewer } from "./globe/createViewer";
import { FlightLayer, type FlightLayerStatus } from "./layers/flights";
import { RegionSelectTool, type RegionBBox } from "./tools/regionSelect";
import { SplatLayer } from "./layers/splats";
import { SplatViewer } from "./components/SplatViewer";
import { SearchBar } from "./components/SearchBar";
import { LayerBar } from "./components/LayerBar";
import { BASE_LAYERS, OVERLAYS, toImageryLayer } from "./layers/basemaps";
import {
  fetchJobs,
  startReconstruction,
  type GeocodeResult,
  type ReconstructionJob,
  type SplatInfo,
} from "./api";

export default function App() {
  const globeRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const toolRef = useRef<RegionSelectTool | null>(null);
  const flightsRef = useRef<FlightLayer | null>(null);
  const baseLayerRef = useRef<Cesium.ImageryLayer | null>(null);
  const overlayLayersRef = useRef<Map<string, Cesium.ImageryLayer>>(new Map());

  const [flightStatus, setFlightStatus] = useState<FlightLayerStatus | null>(null);
  const [flightsOn, setFlightsOn] = useState(true);
  const [selecting, setSelecting] = useState(false);
  const [region, setRegion] = useState<RegionBBox | null>(null);
  const [baseId, setBaseId] = useState(BASE_LAYERS[0].id);
  const [activeOverlays, setActiveOverlays] = useState<Set<string>>(new Set());
  const [jobs, setJobs] = useState<ReconstructionJob[]>([]);
  const [jobError, setJobError] = useState<string | null>(null);
  const [photosDir, setPhotosDir] = useState("");
  const [splats, setSplats] = useState<SplatInfo[]>([]);
  const [exploring, setExploring] = useState<SplatInfo | null>(null);
  const splatLayerRef = useRef<SplatLayer | null>(null);
  const placeholderIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!globeRef.current) return;

    const viewer = createViewer(globeRef.current);
    viewerRef.current = viewer;
    baseLayerRef.current = viewer.imageryLayers.get(0);

    const flights = new FlightLayer(viewer, setFlightStatus);
    flightsRef.current = flights;
    flights.start();

    const splatLayer = new SplatLayer(viewer);
    splatLayerRef.current = splatLayer;
    void splatLayer.refresh().then(setSplats).catch(() => {});

    toolRef.current = new RegionSelectTool(viewer, (bbox) => {
      setRegion(bbox);
      setSelecting(false);
    });

    return () => {
      flights.stop();
      flightsRef.current = null;
      splatLayerRef.current?.destroy();
      splatLayerRef.current = null;
      toolRef.current?.cancel();
      viewer.destroy();
      viewerRef.current = null;
      baseLayerRef.current = null;
      overlayLayersRef.current.clear();
    };
  }, []);

  const applyJobs = (list: ReconstructionJob[]) => {
    setJobs(list);
    for (const job of list) {
      if (job.status === "done" && job.result && !placeholderIds.current.has(job.id)) {
        placeholderIds.current.add(job.id);
        if (job.result.tileset_url) {
          // Real reconstruction — stream the new splat tileset onto the globe.
          void splatLayerRef.current?.refresh().then(setSplats).catch(() => {});
        } else {
          addPlaceholder(job);
        }
      }
    }
  };

  // One fetch on mount (jobs survive page reloads while the backend runs)…
  useEffect(() => {
    void fetchJobs().then(applyJobs).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // …then keep polling as long as any job is queued/running. Each poll
  // updates `jobs`, which re-arms this effect — the loop stops by itself.
  useEffect(() => {
    if (!jobs.some((j) => j.status === "queued" || j.status === "running")) return;
    const timer = window.setTimeout(() => {
      void fetchJobs().then(applyJobs).catch(() => {});
    }, 2000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  const addPlaceholder = (job: ReconstructionJob) => {
    const viewer = viewerRef.current;
    if (!viewer || !job.result) return;
    viewer.entities.add({
      id: `recon-${job.id}`,
      name: job.name,
      rectangle: {
        coordinates: Cesium.Rectangle.fromDegrees(
          job.bbox.west,
          job.bbox.south,
          job.bbox.east,
          job.bbox.north,
        ),
        material: Cesium.Color.fromCssColorString("#35d0e0").withAlpha(0.18),
        outline: true,
        outlineColor: Cesium.Color.fromCssColorString("#35d0e0"),
      },
      position: Cesium.Cartesian3.fromDegrees(job.result.center.lon, job.result.center.lat),
      label: {
        text: `${job.name}\n(splat placeholder)`,
        font: "13px sans-serif",
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        backgroundColor: Cesium.Color.BLACK.withAlpha(0.6),
      },
    });
  };

  const reconstruct = async () => {
    if (!region) return;
    setJobError(null);
    try {
      const job = await startReconstruction(
        `Region ${jobs.length + 1}`,
        region,
        photosDir.trim() || undefined,
      );
      setJobs((prev) => [job, ...prev]); // arms the polling effect
      clearRegion();
    } catch (err) {
      setJobError((err as Error).message);
    }
  };

  const changeBase = (id: string) => {
    const viewer = viewerRef.current;
    const def = BASE_LAYERS.find((d) => d.id === id);
    if (!viewer || !def || id === baseId) return;
    if (baseLayerRef.current) viewer.imageryLayers.remove(baseLayerRef.current, true);
    const layer = toImageryLayer(def);
    viewer.imageryLayers.add(layer, 0); // overlays keep their slots above
    baseLayerRef.current = layer;
    setBaseId(id);
  };

  const toggleOverlay = (id: string) => {
    const viewer = viewerRef.current;
    const def = OVERLAYS.find((d) => d.id === id);
    if (!viewer || !def) return;
    const layers = overlayLayersRef.current;

    const existing = layers.get(id);
    if (existing) {
      viewer.imageryLayers.remove(existing, true);
      layers.delete(id);
    } else {
      // Insert in catalog order (bottom to top) so stacking stays stable no
      // matter the toggle sequence — borders are last, i.e. always on top.
      const rank = (overlayId: string) => OVERLAYS.findIndex((d) => d.id === overlayId);
      const below = [...layers.keys()].filter((k) => rank(k) < rank(id)).length;
      const layer = toImageryLayer(def);
      viewer.imageryLayers.add(layer, 1 + below);
      layers.set(id, layer);
    }
    setActiveOverlays(new Set(layers.keys()));
  };

  const toggleFlights = () => {
    const flights = flightsRef.current;
    if (!flights) return;
    if (flightsOn) {
      flights.stop();
      setFlightStatus(null);
      setFlightsOn(false);
    } else {
      flights.start();
      setFlightsOn(true);
    }
  };

  const flyTo = (r: GeocodeResult) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (r.boundingbox.length === 4) {
      const [south, north, west, east] = r.boundingbox;
      viewer.camera.flyTo({
        destination: Cesium.Rectangle.fromDegrees(west, south, east, north),
      });
    } else {
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(r.lon, r.lat, 15_000),
      });
    }
  };

  const toggleSelect = () => {
    const tool = toolRef.current;
    if (!tool) return;
    if (selecting) {
      tool.cancel();
      setSelecting(false);
    } else {
      setRegion(null);
      tool.start();
      setSelecting(true);
    }
  };

  const clearRegion = () => {
    toolRef.current?.cancel();
    setRegion(null);
    setSelecting(false);
  };

  return (
    <div className="app">
      <div ref={globeRef} className="globe" />

      <div className="panel">
        <h1>TerraSplat</h1>
        <SearchBar onSelect={flyTo} />

        <button className={flightsOn ? "active" : ""} onClick={toggleFlights}>
          ✈ Air traffic: {flightsOn ? "on" : "off"}
        </button>

        <button className={selecting ? "active" : ""} onClick={toggleSelect}>
          {selecting ? "Cancel selection (or double-click to finish)" : "▰ Select region"}
        </button>
        {selecting && (
          <p className="hint">Click to add vertices · double-click to finish</p>
        )}

        {region && (
          <div className="region">
            <h2>Selected region</h2>
            <code>
              {region.south.toFixed(4)}, {region.west.toFixed(4)} →{" "}
              {region.north.toFixed(4)}, {region.east.toFixed(4)}
            </code>
            <input
              className="photos-input"
              type="text"
              value={photosDir}
              onChange={(e) => setPhotosDir(e.target.value)}
              placeholder="Photo folder, e.g. C:\photos\landmark"
              spellCheck={false}
            />
            <p className="hint">
              20+ overlapping photos of the landmark. Leave blank for a quick demo run.
            </p>
            <button onClick={() => void reconstruct()}>
              ✦ Reconstruct in 3D{photosDir.trim() ? "" : " (demo)"}
            </button>
            <button onClick={clearRegion}>Clear</button>
            {jobError && <p className="hint error">{jobError}</p>}
          </div>
        )}

        {splats.length > 0 && (
          <div className="jobs">
            <h2>3D scenes</h2>
            {splats.map((s) => (
              <div key={s.id} className="job">
                <div className="job-head">
                  <span>{s.name}</span>
                  <span>
                    <button className="mini primary" onClick={() => setExploring(s)}>
                      ⬡ Explore in 3D
                    </button>{" "}
                    <button className="mini" onClick={() => splatLayerRef.current?.flyTo(s.id)}>
                      ➤ map
                    </button>
                  </span>
                </div>
                {!s.georeferenced && (
                  <p className="hint">map placement approximate — photos had no GPS anchors</p>
                )}
              </div>
            ))}
          </div>
        )}

        {jobs.length > 0 && (
          <div className="jobs">
            <h2>Reconstructions</h2>
            {jobs.map((job) => (
              <div key={job.id} className="job">
                <div className="job-head">
                  <span>{job.name}</span>
                  <span className={`job-status ${job.status}`}>
                    {job.status === "running" ? job.stage : job.status}
                  </span>
                </div>
                {(job.status === "running" || job.status === "queued") && (
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.round(job.progress * 100)}%` }}
                    />
                  </div>
                )}
                {job.status === "failed" && <p className="hint error">{job.error}</p>}
              </div>
            ))}
          </div>
        )}

        <div className="status">
          {flightStatus?.state === "ok" && (
            <span>
              ✈ {flightStatus.count.toLocaleString()} aircraft{" "}
              {flightStatus.scope === "global" ? "worldwide" : "in view"}
            </span>
          )}
          {flightStatus?.state === "rate-limited" && (
            <span className="error">
              ✈ OpenSky daily quota exhausted — retrying every 2 min. Free API credentials
              (opensky-network.org) in backend/.env raise the limit 10×.
            </span>
          )}
          {flightStatus?.state === "error" && (
            <span className="error">✈ flight data unavailable — is the backend running?</span>
          )}
        </div>
      </div>

      <LayerBar
        baseId={baseId}
        onBaseChange={changeBase}
        activeOverlays={activeOverlays}
        onOverlayToggle={toggleOverlay}
      />

      {exploring && <SplatViewer splat={exploring} onClose={() => setExploring(null)} />}
    </div>
  );
}
