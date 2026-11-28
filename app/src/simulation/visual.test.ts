import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { OrbitControls } from "three-stdlib";
import {
  annotationCurve,
  formatMeasurement,
  layoutAnnotations,
} from "./annotation-layout";
import {
  boundsVisible,
  cameraDistance,
  fitZoom,
  restoreZoom,
  resizeZoom,
  settleCameraControls,
  shouldReframe,
} from "./camera";
import {
  createGearScene,
  createPendulumReference,
  createSpringScene,
} from "./examples";
import {
  applyModelSnapshot,
  createModelGraph,
  disposeModelGraph,
  gearGeometry,
  gearPhases,
  modelBounds,
  reconcileModelGraph,
} from "./model-geometry";
import { createSimulationRuntime } from "./runtime";

function cameraFor(scene: ReturnType<typeof createGearScene>) {
  const bounds = modelBounds(scene, true);
  const camera = new THREE.OrthographicCamera(-720, 720, 450, -450, 0.01, 200);
  camera.zoom = fitZoom(bounds, 1440, 900);
  camera.position.set(
    bounds.center[0],
    bounds.center[1],
    bounds.center[2] + cameraDistance(bounds),
  );
  camera.lookAt(new THREE.Vector3(...bounds.center));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

test("shared transparent-preview geometry contains authored topology and source colours only", () => {
  const scene = createPendulumReference(false);
  const bob = scene.objects.find((o) => o.kind === "bob")!;
  bob.color = "#ff0000";
  const model = createModelGraph(scene);
  assert.equal(model.objects.size, scene.objects.length);
  assert.equal(model.connections.size, 1);
  assert.equal(model.root.children.length, scene.objects.length + 1);
  assert.deepEqual(model.objects.get(bob.id)!.position.toArray(), bob.position);
  const sphere = model.objects.get(bob.id)!.children[0] as THREE.Mesh<
    THREE.BufferGeometry,
    THREE.MeshPhysicalMaterial
  >;
  assert.equal(sphere.material.color.getHexString(), "ff0000");
  assert.ok(sphere.material instanceof THREE.MeshPhysicalMaterial);
  assert.ok(!model.root.getObjectByName("floor"));
  assert.ok(!model.root.getObjectByName("stand"));
  disposeModelGraph(model);
});

test("incremental pendulum and gear edits retain unchanged object identities and retire removals", () => {
  const single = createPendulumReference(false),
    double = createPendulumReference(true);
  const model = createModelGraph(single),
    existing = new Map(model.objects);
  reconcileModelGraph(model, double);
  assert.equal(model.objects.size, double.objects.length);
  for (const [id, object] of existing)
    assert.equal(model.objects.get(id), object);
  reconcileModelGraph(model, single);
  applyModelSnapshot(model, createSimulationRuntime(single).snapshot(), 1);
  assert.equal(model.objects.size, single.objects.length);
  assert.equal(
    model.root.children.filter((o) => o.userData.retiring).length,
    0,
  );
  disposeModelGraph(model);

  const pair = createGearScene(2),
    train = createGearScene(3),
    gears = createModelGraph(pair);
  const driver = gears.objects.get("driver")!;
  reconcileModelGraph(gears, train);
  assert.equal(gears.objects.size, 3);
  assert.equal(gears.objects.get("driver"), driver);
  const edited = structuredClone(train);
  edited.objects[0].color = "#9c2929";
  reconcileModelGraph(gears, edited);
  assert.equal(gears.objects.get("driver"), driver);
  assert.equal(
    (
      driver.children[0] as THREE.Mesh<
        THREE.BufferGeometry,
        THREE.MeshPhysicalMaterial
      >
    ).material.color.getHexString(),
    "9c2929",
  );
  assert.equal(
    gears.connections.size,
    0,
    "meshing constraints add no invented physical rods",
  );
  disposeModelGraph(gears);
});

test("gear preview phase equals live initial pose and physics adds angular displacement once", () => {
  const scene = createGearScene(3),
    model = createModelGraph(scene),
    runtime = createSimulationRuntime(scene);
  const phases = gearPhases(scene);
  for (const [id, group] of model.objects)
    assert.equal(group.rotation.z, phases.get(id));
  runtime.step(0.1);
  const snapshot = runtime.snapshot();
  applyModelSnapshot(model, snapshot, 0.1);
  for (const [id, group] of model.objects)
    assert.ok(
      Math.abs(group.rotation.z - (phases.get(id)! + snapshot.rotations[id])) <
        1e-10,
    );
  assert.ok(snapshot.rotations.driver * snapshot.rotations.driven < 0);
  disposeModelGraph(model);
});

test("procedural spur profile uses diagram dimensions without invalid vertices", () => {
  const geometry = gearGeometry(0.5, 20, 0.16);
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox!;
  assert.ok(bounds.max.x <= 0.56 && bounds.max.x >= 0.54);
  assert.ok(bounds.max.z > 0.08 && bounds.max.z < 0.09);
  for (const value of geometry.attributes.position.array)
    assert.ok(Number.isFinite(value));
  geometry.dispose();
});

test("camera fits meaningful model bounds and reframes only newly out-of-view geometry", () => {
  const pair = createGearScene(2),
    before = modelBounds(pair, true),
    camera = cameraFor(pair);
  assert.ok(boundsVisible(before, camera));
  const propertyEdit = structuredClone(pair);
  propertyEdit.objects[0].color = "#ff0000";
  assert.equal(
    shouldReframe(before, modelBounds(propertyEdit, true), camera),
    false,
  );
  const train = createGearScene(3),
    after = modelBounds(train, true);
  assert.equal(
    shouldReframe(before, after, camera),
    !boundsVisible(after, camera),
  );
  const distant = {
    ...after,
    max: [after.max[0] + 5, after.max[1], after.max[2]] as [
      number,
      number,
      number,
    ],
  };
  assert.equal(shouldReframe(before, distant, camera), true);
  assert.equal(shouldReframe(after, before, camera), false);
  assert.equal(
    restoreZoom(
      {
        position: [0, 0, 8],
        target: [0, 0, 0],
        zoom: 100,
        width: 1000,
        height: 800,
      },
      500,
      800,
    ),
    50,
  );
});

test("spring fit includes gravitational equilibrium and full local oscillation", () => {
  const scene = createSpringScene(),
    spring = scene.connections.find((c) => c.kind === "spring")!,
    block = scene.objects.find((o) => o.kind === "block")!,
    anchor = scene.objects.find((o) => o.kind === "anchor")!;
  if (spring.kind !== "spring" || block.kind !== "block") return;
  spring.stiffness = 0.1;
  const equilibrium =
    spring.restLength + (block.mass * scene.gravity) / spring.stiffness;
  const lowest =
    anchor.position[1] -
    equilibrium -
    Math.abs(anchor.position[1] - block.position[1] - equilibrium) -
    block.size[1] / 2;
  const bounds = modelBounds(scene, true);
  assert.ok(bounds.min[1] <= lowest);
  assert.ok(
    fitZoom(bounds, 800, 600) < 8,
    "weak springs must be allowed to fit without a fixed zoom floor",
  );
});

test("handwritten labels avoid each other, screen edges and playback using measured heights", () => {
  const placement = layoutAnnotations(
    [
      {
        id: "a",
        targetX: 400,
        targetY: 250,
        x: 400,
        y: 520,
        priority: 4,
        height: 132,
      },
      {
        id: "b",
        targetX: 405,
        targetY: 260,
        x: 405,
        y: 520,
        priority: 3,
        height: 155,
      },
      { id: "c", targetX: -50, targetY: 200, x: 0, y: 0, priority: 5 },
    ],
    820,
    600,
    { x: 310, y: 190, w: 180, h: 160 },
  );
  assert.equal(placement.has("c"), false);
  assert.equal(placement.size, 2);
  const labels = [...placement.values()];
  for (const r of labels) {
    assert.ok(r.x >= 18 && r.x + r.w <= 802);
    assert.ok(r.y >= 20 && r.y + r.h <= 500);
  }
  const [a, b] = labels;
  assert.ok(
    a.x + a.w + 10 <= b.x ||
      b.x + b.w + 10 <= a.x ||
      a.y + a.h + 10 <= b.y ||
      b.y + b.h + 10 <= a.y,
  );
  assert.ok(annotationCurve(a, 400, 250, -1.2).endsWith("400.0,250.0"));
  assert.ok(annotationCurve(a, 400, 250, 1.2).endsWith("400.0,250.0"));
  assert.equal(formatMeasurement(-30, "rpm"), "-30.0 rpm");
  assert.equal(formatMeasurement(Number.NaN, "m"), "—");
});

test("completed gestures clear inertia without changing camera or orbit target", () => {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 200);
  camera.position.set(3, 2, 8);
  const controls = new OrbitControls(camera);
  controls.enableDamping = true;
  controls.dampingFactor = 0.14;
  controls.setAzimuthalAngle(0.8);
  const position = camera.position.clone(),
    target = controls.target.clone();
  settleCameraControls(controls);
  assert.ok(camera.position.distanceTo(position) < 1e-10);
  assert.ok(controls.target.distanceTo(target) < 1e-10);
  for (let i = 0; i < 30; i++) controls.update();
  assert.ok(camera.position.distanceTo(position) < 1e-10);
  controls.dispose();
});

test("orientation round trips preserve relative model zoom without compounded shrink", () => {
  for (const scene of [createGearScene(3), createPendulumReference(true)]) {
    const bounds = modelBounds(scene, true),
      landscape = { width: 1132, height: 722 },
      portrait = { width: 772, height: 1082 },
      original = fitZoom(bounds, landscape.width, landscape.height) * 1.6;
    let zoom = original;
    for (let i = 0; i < 10; i++) {
      zoom = resizeZoom(
        zoom,
        bounds,
        landscape.width,
        landscape.height,
        portrait.width,
        portrait.height,
      );
      assert.ok(
        Math.abs(
          zoom / fitZoom(bounds, portrait.width, portrait.height) - 1.6,
        ) < 1e-10,
      );
      const reopened = restoreZoom(
        { position: [0, 0, 8], target: [0, 0, 0], zoom, bounds, ...portrait },
        landscape.width,
        landscape.height,
      );
      zoom = resizeZoom(
        zoom,
        bounds,
        portrait.width,
        portrait.height,
        landscape.width,
        landscape.height,
      );
      assert.ok(Math.abs(zoom - original) < 1e-10);
      assert.ok(Math.abs(reopened - original) < 1e-10);
    }
  }
});
