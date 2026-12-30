export type OrbitFormation = 0 | 1 | 2 | 3;

export interface AnchorProjection {
  id: "ring-0" | "ring-1" | "ring-2";
  xPct: number;
  yPct: number;
  visible: boolean;
}

export interface OrbitEngineCallbacks {
  onAnchors?: (anchors: AnchorProjection[]) => void;
}
