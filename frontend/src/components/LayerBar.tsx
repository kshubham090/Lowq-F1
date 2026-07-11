import { BASE_LAYERS, OVERLAYS } from "../layers/basemaps";

interface Props {
  baseId: string;
  onBaseChange: (id: string) => void;
  activeOverlays: Set<string>;
  onOverlayToggle: (id: string) => void;
}

/** Bottom-center chip bar: pick one base view, toggle any data overlays. */
export function LayerBar({ baseId, onBaseChange, activeOverlays, onOverlayToggle }: Props) {
  return (
    <div className="layerbar">
      <div className="layerbar-group">
        {BASE_LAYERS.map((def) => (
          <button
            key={def.id}
            className={`chip ${baseId === def.id ? "active" : ""}`}
            onClick={() => onBaseChange(def.id)}
            title={def.label}
          >
            <span className="chip-icon">{def.icon}</span> {def.label}
          </button>
        ))}
      </div>
      <div className="layerbar-divider" />
      <div className="layerbar-group">
        {OVERLAYS.map((def) => (
          <button
            key={def.id}
            className={`chip ${activeOverlays.has(def.id) ? "active" : ""}`}
            onClick={() => onOverlayToggle(def.id)}
            title={`Toggle ${def.label} overlay`}
          >
            <span className="chip-icon">{def.icon}</span> {def.label}
          </button>
        ))}
      </div>
    </div>
  );
}
