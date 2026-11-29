import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { ChalkCadMaterials } from "./materials";

test("Graphite keeps clipping, selection, and GPU material cleanup connected", () => {
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const materials = new ChalkCadMaterials(plane);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry());
  const root = new THREE.Group().add(mesh);
  const records = materials.instrumentObject(root, "graphite");
  assert.equal(mesh.material, materials.graphiteMat);
  assert.equal(records[0].edges?.material, materials.graphiteEdgeMat);
  materials.syncClipPlane(plane, true);
  assert.equal(materials.graphiteMat.clippingPlanes?.[0], plane);
  assert.equal(materials.graphiteEdgeMat.clippingPlanes?.[0], plane);
  materials.applyRenderMode(records, "graphite", new Set([mesh]), true);
  assert.equal(mesh.material, materials.highlightDarkMat);
  assert.equal(materials.highlightDarkMat.color.getHex(), 0xff5b1f);
  assert.equal(records[0].capMesh.visible, true);
  materials.syncClipPlane(plane, false);
  assert.deepEqual(materials.graphiteMat.clippingPlanes, []);
  let disposed = 0;
  materials.graphiteMat.addEventListener("dispose", () => disposed++);
  materials.graphiteEdgeMat.addEventListener("dispose", () => disposed++);
  materials.disposeRecords(records);
  materials.dispose();
  assert.equal(disposed, 2);
});
