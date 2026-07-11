import * as Cesium from "cesium";
import { fetchSplats, type SplatInfo } from "../api";

/**
 * Reconstructed splat scenes, streamed onto the globe as 3D Tiles.
 * Cesium ≥1.139 renders KHR_gaussian_splatting (+ SPZ) content natively
 * through the ordinary Cesium3DTileset — no special primitive needed.
 */
export class SplatLayer {
  private loaded = new Map<string, Cesium.Cesium3DTileset>();

  constructor(private viewer: Cesium.Viewer) {}

  /** Fetch the scene list and load any tilesets not yet on the globe. */
  async refresh(): Promise<SplatInfo[]> {
    const splats = await fetchSplats();
    for (const splat of splats) {
      if (this.loaded.has(splat.id)) continue;
      try {
        const tileset = await Cesium.Cesium3DTileset.fromUrl(splat.tileset_url, {
          maximumScreenSpaceError: 16,
        });
        this.viewer.scene.primitives.add(tileset);
        this.loaded.set(splat.id, tileset);
      } catch (err) {
        console.error(`splat ${splat.id} failed to load`, err);
      }
    }
    return splats;
  }

  flyTo(id: string): void {
    const tileset = this.loaded.get(id);
    if (tileset) void this.viewer.flyTo(tileset);
  }

  destroy(): void {
    for (const tileset of this.loaded.values()) {
      this.viewer.scene.primitives.remove(tileset);
    }
    this.loaded.clear();
  }
}
