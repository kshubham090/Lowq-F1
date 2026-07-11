/** Minimal typings for @mkkellogg/gaussian-splats-3d (ships untyped). */
declare module "@mkkellogg/gaussian-splats-3d" {
  export interface ViewerOptions {
    rootElement?: HTMLElement;
    cameraUp?: number[];
    initialCameraPosition?: number[];
    initialCameraLookAt?: number[];
    sharedMemoryForWorkers?: boolean;
    selfDrivenMode?: boolean;
  }

  export interface AddSplatSceneOptions {
    showLoadingUI?: boolean;
    progressiveLoad?: boolean;
    splatAlphaRemovalThreshold?: number;
    scale?: number[];
    rotation?: number[];
    position?: number[];
  }

  export class Viewer {
    constructor(options?: ViewerOptions);
    addSplatScene(url: string, options?: AddSplatSceneOptions): Promise<void>;
    start(): void;
    dispose(): Promise<void>;
  }
}
