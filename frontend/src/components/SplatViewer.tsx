import { useEffect, useRef, useState } from "react";
import * as GaussianSplats3D from "@mkkellogg/gaussian-splats-3d";
import type { SplatInfo } from "../api";

interface Props {
  splat: SplatInfo;
  onClose: () => void;
}

/**
 * Immersive explorer: a full-screen Gaussian-splat renderer (three.js based)
 * for walking around a reconstructed scene — separate from the globe, which
 * only marks where scenes live. Mouse-drag orbits, wheel zooms; the library
 * also supports fly controls with WASD.
 */
export function SplatViewer({ splat, onClose }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!mountRef.current) return;
    const viewer = new GaussianSplats3D.Viewer({
      rootElement: mountRef.current,
      cameraUp: [0, -1, 0], // COLMAP/Brush scenes are y-down
      initialCameraPosition: [0, 0, -5],
      initialCameraLookAt: [0, 0, 0],
      // Shared-memory workers need cross-origin isolation headers the dev
      // server doesn't send; the non-shared path is fine for one scene.
      sharedMemoryForWorkers: false,
    });

    let disposed = false;
    viewer
      .addSplatScene(splat.ply_url, { showLoadingUI: false, progressiveLoad: true })
      .then(() => {
        if (disposed) return;
        viewer.start();
        setStatus("ready");
      })
      .catch((err: unknown) => {
        console.error("splat viewer failed", err);
        if (!disposed) setStatus("error");
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);

    return () => {
      disposed = true;
      window.removeEventListener("keydown", onKey);
      // dispose() tears down the renderer, workers, and GL context.
      void viewer.dispose().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splat.ply_url]);

  return (
    <div className="splat-modal">
      <div ref={mountRef} className="splat-canvas" />
      <div className="splat-topbar">
        <div>
          <strong>{splat.name}</strong>
          <span className="splat-help">
            {" "}
            · drag to orbit · wheel to zoom · right-drag to pan · Esc to close
          </span>
        </div>
        <button onClick={onClose}>✕ Close</button>
      </div>
      {status === "loading" && <div className="splat-note">Loading splat…</div>}
      {status === "error" && (
        <div className="splat-note error">
          Could not load this scene — check the backend is running (console has details).
        </div>
      )}
    </div>
  );
}
