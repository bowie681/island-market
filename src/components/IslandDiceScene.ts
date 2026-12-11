import {
  AnimationAction, AnimationMixer, DirectionalLight, Group, HemisphereLight, LoopOnce,
  Material, Mesh, Object3D, OrthographicCamera, Scene, SRGBColorSpace, Texture, WebGLRenderer,
} from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { DICE_ROLL_MS, FINAL_TAP_MS, FIRST_LANDING_MS, SECOND_LANDING_MS } from "./IslandDiceTiming";

export type DiceFaces = [number, number];
export interface DiceScene {
  settle: (faces: DiceFaces) => void;
  play: (faces: DiceFaces) => void;
  lift: (amount: number, x: number, y: number) => void;
  dispose: () => void;
}

function disposeModels(models: GLTF[]) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const geometries = new Set<Mesh["geometry"]>();
  for (const model of models) {
    model.scene.traverse((object: Object3D) => {
      if (!(object instanceof Mesh)) return;
      geometries.add(object.geometry);
      for (const material of [object.material].flat()) materials.add(material);
    });
  }
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    const image = texture.source.data;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
  }
  for (const geometry of geometries) geometry.dispose();
}

export async function createDiceScene(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  onContextLost: () => void,
): Promise<DiceScene> {
  const base = "/assets/island/glb/";
  const loader = new GLTFLoader();
  const load = async (file: string) => {
    const res = await fetch(base + file, { signal });
    if (!res.ok) throw new Error("Dice model unavailable");
    return loader.parseAsync(await res.arrayBuffer(), base);
  };
  const result = await Promise.allSettled([load("dice_tray.glb"), load("die.glb")]);
  const models = result.flatMap(entry => entry.status === "fulfilled" ? [entry.value] : []);
  if (models.length !== 2 || signal.aborted) {
    disposeModels(models);
    throw new Error("Dice scene unavailable");
  }

  const [tray, die] = models;
  const anchors = ["dice_left", "dice_right"].map(name => tray.scene.getObjectByName(name));
  const clips = Array.from({ length: 6 }, (_, i) => die.animations.find(clip => clip.name === "roll_to_" + (i + 1)));
  if (anchors.some(a => !a) || clips.some(c => !c)) {
    disposeModels(models);
    throw new Error("Incomplete dice geometry");
  }
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
  } catch (error) {
    disposeModels(models);
    throw error;
  }
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
  const scene = new Scene();
  scene.add(tray.scene, new HemisphereLight(0xfffaf0, 0x58685a, 2.15));
  const sun = new DirectionalLight(0xfff4dc, 2.25);
  sun.position.set(-2, 5, 3);
  scene.add(sun);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.05, 15);
  camera.position.set(0, 4.5, 2.65);
  camera.lookAt(0, 0.09, 0);
  const dice = anchors.map(anchor => {
    const slot = new Group();
    slot.position.copy(anchor!.position);
    const liftGroup = new Group();
    const body = die.scene.clone(true);
    liftGroup.add(body);
    slot.add(liftGroup);
    scene.add(slot);
    const mixer = new AnimationMixer(body);
    return { mixer, body, liftGroup, actions: clips.map(clip => mixer.clipAction(clip!)) };
  });

  let frame = 0;
  let disposed = false;
  const render = () => { if (!disposed) renderer.render(scene, camera); };
  const stop = () => { cancelAnimationFrame(frame); frame = 0; };
  function resize() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height || disposed) return;
    const aspect = width / height;
    const halfHeight = Math.max(.69, 1.53 / aspect);
    camera.left = -halfHeight * aspect;
    camera.right = halfHeight * aspect;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    render();
  }
  function lift(amount: number, x: number, y: number) {
    for (const [i, d] of dice.entries()) {
      d.liftGroup.position.set(x * .33, amount * (.115 + i * .025), y * .22);
      d.liftGroup.rotation.set(y * .55 - amount * .09, x * .5, amount * (i ? -.12 : .12));
    }
    render();
  }
  function select(faces: DiceFaces) {
    stop();
    return dice.map((d, i) => {
      d.liftGroup.position.set(0, 0, 0);
      d.liftGroup.rotation.set(0, 0, 0);
      d.mixer.stopAllAction();
      const action = d.actions[faces[i] - 1];
      action.reset().setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      return action;
    });
  }
  function pose(actions: AnimationAction[], progress: number[]) {
    for (const [i, action] of actions.entries()) {
      action.time = progress[i] * action.getClip().duration;
      dice[i].mixer.update(0);
    }
    render();
  }
  function settle(faces: DiceFaces) { pose(select(faces), [1, 1]); }
  function play(faces: DiceFaces) {
    const actions = select(faces);
    const start = performance.now();
    function update(now: number) {
      if (disposed) return;
      const elapsed = Math.max(0, now - start);
      const progress = dice.map(({ liftGroup }, i) => {
        const landing = i === 0 ? FIRST_LANDING_MS : SECOND_LANDING_MS;
        const across = Math.min(elapsed / landing, 1);
        const rebound = Math.max(0, Math.min((elapsed - landing) / (FINAL_TAP_MS - landing), 1));
        const spin = Math.min(elapsed / (DICE_ROLL_MS - i * 27), 1);
        const side = i === 0 ? -1 : 1;
        const height = .32 * Math.sin(Math.PI * across) + .083 * Math.sin(Math.PI * rebound);
        liftGroup.position.set(side * (.31 * (1 - across) - .07 * Math.sin(Math.PI * rebound)), height, -.26 * (1 - across));
        liftGroup.rotation.set(side * Math.PI * 2 * (1 - across) ** 2, side * .42 * Math.sin(Math.PI * spin), side * .17 * Math.sin(Math.PI * across));
        return spin;
      });
      pose(actions, progress);
      frame = elapsed < DICE_ROLL_MS && !document.hidden ? requestAnimationFrame(update) : 0;
    }
    update(start);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  function lost(event: Event) {
    event.preventDefault();
    stop();
    onContextLost();
  }
  canvas.addEventListener("webglcontextlost", lost);
  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    observer.disconnect();
    canvas.removeEventListener("webglcontextlost", lost);
    signal.removeEventListener("abort", dispose);
    for (const { mixer, body } of dice) {
      mixer.stopAllAction();
      mixer.uncacheRoot(body);
    }
    disposeModels(models);
    renderer.dispose();
    renderer.forceContextLoss();
  }
  signal.addEventListener("abort", dispose, { once: true });
  resize();
  return { settle, play, lift, dispose };
}
