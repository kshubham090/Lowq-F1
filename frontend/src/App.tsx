import { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";
import { createViewer } from "./globe/createViewer";
import { FlightLayer, type FlightLayerStatus } from "./layers/flights";
import { RegionSelectTool, type RegionBBox } from "./tools/regionSelect";
import { SearchBar } from "./components/SearchBar";
import type { GeocodeResult } from "./api";

export default function App() {
  const globeRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const toolRef = useRef<RegionSelectTool | null>(null);

  const [flightStatus, setFlightStatus] = useState<FlightLayerStatus | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [region, setRegion] = useState<RegionBBox | null>(null);

  useEffect(() => {
    if (!globeRef.current) return;

    const viewer = createViewer(globeRef.current);
    viewerRef.current = viewer;

    const flights = new FlightLayer(viewer, setFlightStatus);
    flights.start();

    toolRef.current = new RegionSelectTool(viewer, (bbox) => {
      setRegion(bbox);
      setSelecting(false);
    });

    return () => {
      flights.stop();
      toolRef.current?.cancel();
      viewer.destroy();
      viewerRef.current = null;
    };
  }, []);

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
            <button disabled title="Reconstruction pipeline lands in Phase 2">
              ✦ Reconstruct in 3D (Phase 2)
            </button>
            <button onClick={clearRegion}>Clear</button>
          </div>
        )}

        <div className="status">
          {flightStatus?.state === "ok" && <span>✈ {flightStatus.count} aircraft in view</span>}
          {flightStatus?.state === "zoom-in" && <span>✈ zoom in to see live flights</span>}
          {flightStatus?.state === "error" && (
            <span className="error">✈ flight data unavailable — is the backend running?</span>
          )}
        </div>
      </div>
    </div>
  );
}
