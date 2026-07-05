import * as Cesium from "cesium";

export interface RegionBBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/**
 * Polygon region selector: click to add vertices, double-click to finish.
 * The completed bbox is what Phase 2 will hand to the reconstruction
 * pipeline as the area of interest.
 */
export class RegionSelectTool {
  private handler: Cesium.ScreenSpaceEventHandler | null = null;
  private positions: Cesium.Cartesian3[] = [];
  private drawEntity: Cesium.Entity | null = null;
  private resultEntity: Cesium.Entity | null = null;

  constructor(
    private viewer: Cesium.Viewer,
    private onComplete: (bbox: RegionBBox) => void,
  ) {}

  get isActive(): boolean {
    return this.handler !== null;
  }

  start(): void {
    if (this.handler) return;
    this.clearResult();
    this.positions = [];

    this.drawEntity = this.viewer.entities.add({
      polygon: {
        // CallbackProperty keeps the preview polygon live while clicking.
        hierarchy: new Cesium.CallbackProperty(
          () => new Cesium.PolygonHierarchy(this.positions),
          false,
        ),
        material: Cesium.Color.CYAN.withAlpha(0.25),
        outline: false,
      },
      polyline: {
        positions: new Cesium.CallbackProperty(
          () =>
            this.positions.length > 1
              ? [...this.positions, this.positions[0]]
              : this.positions,
          false,
        ),
        width: 2,
        material: Cesium.Color.CYAN,
        clampToGround: false,
      },
    });

    this.handler = new Cesium.ScreenSpaceEventHandler(this.viewer.scene.canvas);

    this.handler.setInputAction((event: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const position = this.pick(event.position);
      if (position) this.positions.push(position);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    this.handler.setInputAction(() => this.finish(), Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  }

  cancel(): void {
    this.teardown();
    this.clearResult();
  }

  private pick(screenPosition: Cesium.Cartesian2): Cesium.Cartesian3 | undefined {
    return this.viewer.camera.pickEllipsoid(
      screenPosition,
      this.viewer.scene.globe.ellipsoid,
    );
  }

  private finish(): void {
    if (this.positions.length < 3) return;

    const cartographics = this.positions.map((p) =>
      Cesium.Cartographic.fromCartesian(p),
    );
    const lons = cartographics.map((c) => Cesium.Math.toDegrees(c.longitude));
    const lats = cartographics.map((c) => Cesium.Math.toDegrees(c.latitude));
    const bbox: RegionBBox = {
      west: Math.min(...lons),
      south: Math.min(...lats),
      east: Math.max(...lons),
      north: Math.max(...lats),
    };

    // Freeze the polygon as a static entity for display.
    this.resultEntity = this.viewer.entities.add({
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy([...this.positions]),
        material: Cesium.Color.CYAN.withAlpha(0.2),
      },
      polyline: {
        positions: [...this.positions, this.positions[0]],
        width: 2,
        material: Cesium.Color.CYAN,
      },
    });

    this.teardown();
    this.onComplete(bbox);
  }

  private teardown(): void {
    this.handler?.destroy();
    this.handler = null;
    if (this.drawEntity) this.viewer.entities.remove(this.drawEntity);
    this.drawEntity = null;
    this.positions = [];
  }

  private clearResult(): void {
    if (this.resultEntity) this.viewer.entities.remove(this.resultEntity);
    this.resultEntity = null;
  }
}
