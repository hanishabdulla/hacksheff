import * as THREE from "three";
import type { ModelBounds } from "./model-geometry";
import type { Vector3 } from "./contracts";
export type WorkshopView = "front" | "side" | "isometric" | "reset";
export const VIEW_DIRECTIONS: Record<WorkshopView, Vector3> = {
  front: [0, 0, 1],
  side: [1, 0.03, 0.09],
  isometric: [0.62, 0.28, 1],
  reset: [0.34, 0.14, 1],
};
export function fitZoom(
  bounds: ModelBounds,
  width: number,
  height: number,
  padding = 0.55,
) {
  return Math.max(
    0.05,
    Math.min(
      width / Math.max(bounds.size[0], 0.6),
      height / Math.max(bounds.size[1], 0.6),
    ) * padding,
  );
}
export function cameraDistance(bounds: ModelBounds) {
  return Math.max(bounds.radius * 5, 4);
}
export function boundsVisible(
  bounds: ModelBounds,
  camera: THREE.Camera,
  limit = 0.88,
) {
  for (const x of [bounds.min[0], bounds.max[0]])
    for (const y of [bounds.min[1], bounds.max[1]])
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const p = new THREE.Vector3(x, y, z).project(camera);
        if (
          Math.abs(p.x) > limit ||
          Math.abs(p.y) > limit ||
          p.z < -1 ||
          p.z > 1
        )
          return false;
      }
  return true;
}
export function shouldReframe(
  previous: ModelBounds,
  next: ModelBounds,
  camera: THREE.Camera,
) {
  const expanded =
    next.min.some((v, i) => v < previous.min[i] - 0.02) ||
    next.max.some((v, i) => v > previous.max[i] + 0.02);
  return expanded && !boundsVisible(next, camera);
}
export interface RetainedCamera {
  bounds?: ModelBounds;
  position: Vector3;
  target: Vector3;
  zoom: number;
  width: number;
  height: number;
}
export function restoreZoom(
  saved: RetainedCamera,
  width: number,
  height: number,
) {
  return saved.bounds
    ? resizeZoom(
        saved.zoom,
        saved.bounds,
        saved.width,
        saved.height,
        width,
        height,
      )
    : saved.zoom * Math.min(width / saved.width, height / saved.height);
}

/** Preserve a student's zoom relative to the model fit as the limiting screen axis changes. */
export function resizeZoom(
  zoom: number,
  bounds: ModelBounds,
  previousWidth: number,
  previousHeight: number,
  width: number,
  height: number,
) {
  return (
    (zoom * fitZoom(bounds, width, height)) /
    fitZoom(bounds, previousWidth, previousHeight)
  );
}

/** Clear OrbitControls' frame-count inertia without consuming it as a final camera jump.
 * A completed gesture must not keep moving the view while a student adjusts parameters.
 */
export function settleCameraControls(controls: {
  object: THREE.Camera;
  target: THREE.Vector3;
  enableDamping: boolean;
  update: () => unknown;
}) {
  const position = controls.object.position.clone(),
    rotation = controls.object.quaternion.clone(),
    target = controls.target.clone(),
    damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.object.position.copy(position);
  controls.object.quaternion.copy(rotation);
  controls.target.copy(target);
  controls.enableDamping = damping;
  controls.update();
}
