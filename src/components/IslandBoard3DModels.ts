import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Terrain } from "../shared/model";

export const TERRAIN_MODELS = {
  wood: "terrain_forest",
  wool: "terrain_pasture",
  grain: "terrain_wheat",
  brick: "terrain_clay",
  ore: "terrain_ore",
  desert: "terrain_desert",
} as const satisfies Record<Terrain, string>;

const MODEL_NAMES = [
  ...Object.values(TERRAIN_MODELS), "hex_base", "shore_edge", "sea_surface",
  "number_token", "harbor", "traveler", "village", "city", "road",
] as const;

export type ModelName = (typeof MODEL_NAMES)[number];
export type IslandModels = Map<ModelName, THREE.Group>;
type Anchor = [number, number, number];

export interface TerrainAnchors {
  terrainBaseY: number;
  terrains: Record<Terrain, { token_center: Anchor; robber_anchor: Anchor }>;
}

function isAnchor(value: unknown): value is Anchor {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

export async function loadIslandAnchors(signal: AbortSignal): Promise<TerrainAnchors> {
  const response = await fetch("/assets/island/anchors.json", { signal });
  if (!response.ok) throw new Error(`Island anchors HTTP ${response.status}`);
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("terrainBaseY" in data) || !("terrains" in data) ||
      !Number.isFinite(data.terrainBaseY) || !data.terrains || typeof data.terrains !== "object") {
    throw new Error("Invalid island anchors");
  }
  const terrains = data.terrains as Record<string, unknown>;
  for (const key of Object.keys(TERRAIN_MODELS)) {
    const anchor = terrains[key];
    if (!anchor || typeof anchor !== "object" || !("token_center" in anchor) || !("robber_anchor" in anchor) ||
        !isAnchor(anchor.token_center) || !isAnchor(anchor.robber_anchor)) {
      throw new Error(`Missing island anchors for ${key}`);
    }
  }
  return data as TerrainAnchors;
}

function modelMaterials(mesh: THREE.Mesh): THREE.Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

function disposeTextures(textures: Set<THREE.Texture>) {
  const images = new Set<ImageBitmap>();
  for (const texture of textures) {
    texture.dispose();
    const image: unknown = texture.source.data;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) images.add(image);
  }
  for (const image of images) image.close();
}

export function disposeIslandModels(models: Iterable<THREE.Group>) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  for (const model of models) {
    model.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      geometries.add(object.geometry);
      for (const material of modelMaterials(object)) materials.add(material);
    });
  }
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) textures.add(value);
    }
    material.dispose();
  }
  disposeTextures(textures);
}

export async function loadIslandModels(signal: AbortSignal): Promise<IslandModels> {
  const loader = new GLTFLoader();
  const models: IslandModels = new Map();
  let abandoned = false;

  try {
    await Promise.all(MODEL_NAMES.map(async (name) => {
      const response = await fetch(`/assets/island/glb/${name}.glb`, { signal });
      if (!response.ok) throw new Error(`Island model ${name} HTTP ${response.status}`);
      const buffer = await response.arrayBuffer();
      signal.throwIfAborted();
      const { scene } = await loader.parseAsync(buffer, "/assets/island/glb/");
      if (abandoned || signal.aborted) {
        disposeIslandModels([scene]);
        return;
      }
      scene.updateMatrixWorld(true);
      models.set(name, scene);
    }));
    signal.throwIfAborted();

    // The terrain GLBs embed identical copies of this atlas.
    let atlas: THREE.Texture | null = null;
    const redundantTextures = new Set<THREE.Texture>();
    for (const model of models.values()) {
      model.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        for (const material of modelMaterials(object)) {
          if (!(material instanceof THREE.MeshStandardMaterial)) continue;
          if (material.name === "player_tint") material.color.set(0xffffff);
          if (material.map?.name !== "Island_Terrain_512") continue;
          atlas ??= material.map;
          if (material.map === atlas) continue;
          redundantTextures.add(material.map);
          material.map = atlas;
        }
      });
    }
    disposeTextures(redundantTextures);
    return models;
  } catch (error) {
    abandoned = true;
    disposeIslandModels(models.values());
    throw error;
  }
}

export interface Placement {
  point: THREE.Vector3;
  angle?: number;
  scale?: number;
  color?: THREE.Color;
}

export class ModelInstances {
  private readonly parts: {
    mesh: THREE.InstancedMesh;
    transform: THREE.Matrix4;
    tint: boolean;
  }[] = [];

  constructor(parent: THREE.Object3D, model: THREE.Group, capacity: number, dynamic: boolean) {
    model.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const mesh = new THREE.InstancedMesh(object.geometry, object.material, capacity);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      if (dynamic) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      parent.add(mesh);
      this.parts.push({
        mesh, transform: object.matrixWorld,
        tint: modelMaterials(object).every((material) => material.name === "player_tint"),
      });
    });
  }

  private readonly pose = new THREE.Object3D();
  private readonly matrix = new THREE.Matrix4();

  setOne(index: number, { point, angle = 0, scale = 1, color }: Placement, length = 1, lift = 0, offset = 0) {
    const pose = this.pose;
    pose.position.copy(point);
    pose.position.y += lift;
    pose.position.x += Math.cos(angle) * offset;
    pose.position.z -= Math.sin(angle) * offset;
    pose.rotation.y = angle;
    pose.scale.set(scale * length, scale, scale);
    pose.updateMatrix();
    for (const part of this.parts) {
      this.matrix.multiplyMatrices(pose.matrix, part.transform);
      part.mesh.setMatrixAt(index, this.matrix);
      part.mesh.instanceMatrix.needsUpdate = true;
      if (part.tint && color) part.mesh.setColorAt(index, color);
    }
  }

  set(placements: Placement[]) {
    placements.forEach((placement, index) => this.setOne(index, placement));
    for (const { mesh } of this.parts) {
      mesh.count = placements.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose() {
    for (const { mesh } of this.parts) {
      mesh.removeFromParent();
      mesh.dispose();
    }
  }
}
