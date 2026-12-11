import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const { maps } = JSON.parse(readFileSync(new URL("../island-maps.json", import.meta.url), "utf8"));
const map = maps.find(({ rulesId }) => rulesId === "base_4");
const cacheDir = mkdtempSync(join(tmpdir(), "island-board3d-"));
const server = await createServer({
  root, cacheDir, configFile: false, logLevel: "error",
  server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
});
const board = '.island-board3d[data-status="ready"]';
const stage = `${board} .island-board3d__stage`;
const canvas = `${board} canvas`;
const target = (kind, id) => `[data-pick-kind="${kind}"][data-pick-id="${id}"]`;
const mark = (key) => `[data-island-position="${key}"]`;

async function center(locator) {
  const box = await locator.boundingBox();
  assert(box, "target must have a projected position");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function frames(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function showThree(page) {
  await page.getByRole("button", { name: "3D", exact: true }).tap();
  await page.locator(board).waitFor({ timeout: 20_000 });
  await page.waitForFunction((selector) => document.querySelector(selector)?.width > 300, canvas);
  await frames(page);
}

async function expectPick(page, action, kind, id) {
  const before = await page.evaluate(() => window.picks.length);
  await action();
  assert.deepEqual(await page.evaluate((index) => window.picks.slice(index), before), [[kind, id]]);
}

let browser;
try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/test/assets/IslandBoard3D.html`;
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (!existsSync(chromium.executablePath()) && existsSync(macChrome) ? macChrome : undefined);
  browser = await chromium.launch({ executablePath, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const mobile = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
  const page = await browser.newPage(mobile);
  const requests = [];
  const errors = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const draw = WebGL2RenderingContext.prototype.drawElementsInstanced;
    window.boardDraws = 0;
    WebGL2RenderingContext.prototype.drawElementsInstanced = function (...args) {
      window.boardDraws++;
      return draw.apply(this, args);
    };
  });
  await page.goto(url);
  await page.locator(".island-svg").waitFor();
  assert.equal(requests.filter((request) => /\/src\/components\/IslandBoard3D\.tsx|\.glb$|anchors\.json$/.test(request)).length, 0);
  const svg = page.locator(".island-svg");
  const svgVertex = id => svg.locator(`[data-vertex-id="${id}"]`);
  const readBox = () => svg.getAttribute("viewBox");
  const fullBox = await readBox();
  if (process.env.ISLAND_BOARD_2D_PROOF) await page.locator(".board-content").screenshot({ path: process.env.ISLAND_BOARD_2D_PROOF });
  await expectPick(page, () => svgVertex("v:-2,2").tap(), "vertex", "v:-2,2");
  const leftSite = await center(svgVertex("v:0,2"));
  const rightSite = await center(svgVertex("v:1,1"));
  await page.touchscreen.tap((leftSite.x + rightSite.x) / 2, (leftSite.y + rightSite.y) / 2);
  const nearby = page.getByRole("group", { name: "选择落点", exact: true });
  await nearby.waitFor({ timeout: 4000 });
  assert(await svg.locator(".nearby-pin").count() >= 2);
  const option = nearby.getByRole("button").first();
  await expectPick(page, () => option.tap(), "vertex", await option.getAttribute("data-choice-id"));
  await page.getByRole("button", { name: /从列表选位置/ }).tap();
  const listed = page.getByRole("group", { name: "可选位置", exact: true }).getByRole("button").first();
  await expectPick(page, () => listed.tap(), "vertex", await listed.getAttribute("data-choice-id"));
  assert.equal(await listed.count(), 0);
  const touch = await page.context().newCDPSession(page);
  const pivot2D = await center(svg);
  const fingers = spread => [{ id: 1, x: pivot2D.x - spread, y: pivot2D.y }, { id: 2, x: pivot2D.x + spread, y: pivot2D.y }];
  const picksBeforeZoom = await page.evaluate(() => window.picks.length);
  const offset = () => svg.evaluate(el => el.getScreenCTM().e);
  const drag = async (steps, pause = 0) => {
    const time = Date.now() / 1000;
    for (const [i, dx] of steps.entries()) {
      await touch.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart",
        timestamp: time + i * .016, touchPoints: [{ x: pivot2D.x + dx, y: pivot2D.y }] });
    }
    await frames(page);
    const held = await offset();
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [],
      timestamp: time + steps.length * .016 + pause });
    return held;
  };
  const origin = await offset();
  const stretch = await drag([0, 40, 100]);
  assert(stretch - origin > 5 && stretch - origin < 18, "full-map drag must resist at the edge");
  await expect.poll(offset).toBeCloseTo(origin, 2);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(24) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(47) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await frames(page);
  const zoomedBox = await readBox();
  assert(Number(zoomedBox.split(" ")[2]) < Number(fullBox.split(" ")[2]) / 1.5, "pinch must zoom the SVG map");
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pivot2D.x, y: pivot2D.y }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: pivot2D.x + 30, y: pivot2D.y + 10 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.notEqual(await readBox(), zoomedBox, "drag should pan a zoomed SVG map");
  const start = await offset();
  const held = await drag([0, 12, 30, 54]);
  assert(held - start > 40 && held - start < 46, "drag should have some weight");
  await page.waitForTimeout(300);
  const coast = await offset() - held;
  assert(coast > 4 && coast <= 42.1, "a flick should glide briefly and brake");
  const paused = await drag([0, -18, -42], .14);
  await page.waitForTimeout(280);
  assert(Math.abs(await offset() - paused) < .1, "holding still before release must stop momentum");
  await drag([0, -12, -30, -54]);
  await page.touchscreen.tap(pivot2D.x, pivot2D.y);
  const stopped = await offset();
  await page.waitForTimeout(280);
  assert(Math.abs(await offset() - stopped) < .1, "a tap must stop a fling");
  assert.equal(await nearby.count(), 0);
  assert.equal(await page.evaluate(() => window.picks.length), picksBeforeZoom);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await drag([0, 12, 30, 54]);
  await page.waitForTimeout(280);
  assert(Math.abs(await offset() - reduced) < .1, "reduced motion disables coasting");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log("SVG touch: 54px drag moved " + (held - start).toFixed(1) + "px, glide " + coast.toFixed(1)
    + "px, edge resistance, pause, tap-to-stop and reduced motion passed.");
  await page.getByRole("button", { name: "复位视角" }).tap();
  // Chromium may deliver the compatibility click after the touch input completes.
  await page.waitForFunction(expected => {
    const box = document.querySelector(".island-svg").viewBox.baseVal;
    return [box.x, box.y, box.width, box.height].every((value, i) => Math.abs(value - expected[i]) < .00001);
  }, fullBox.split(" ").map(Number), { timeout: 3000 });
  await showThree(page);
  const actualModels = new Set(requests.filter((request) => request.endsWith(".glb")).map((request) => new URL(request).pathname));
  assert.equal(actualModels.size, 15);
  assert.equal(await page.locator(".island-board3d__mark--number").count(), 18);
  assert.equal(await page.locator(".island-board3d__mark--port").count(), 9);
  assert.equal(await page.locator(".island-board3d__mark--seat").count(), 8);
  assert.equal(await page.locator('.island-board3d__mark--number[data-hot="true"] i').count(), 20);
  assert.deepEqual(new Set(await page.locator(".island-board3d__mark--seat").allTextContents()), new Set(["●", "■", "▲", "◆"]));
  for (const port of map.ports) assert.equal(await page.locator(mark(`port:${port.tileId}:${port.side}`)).innerText(), `${port.ratio}∶1`);
  const width = await page.locator(canvas).evaluate((element) => [element.width, element.clientWidth]);
  assert(width[1] <= 360 && width[0] <= width[1] * 1.75);
  const idleDraws = await page.evaluate(() => window.boardDraws);
  assert(idleDraws > 0, "the original GLBs must have produced instanced WebGL draws");
  await frames(page);
  assert.equal(await page.evaluate(() => window.boardDraws), idleDraws, "idle board must not keep drawing");

  const west = await center(page.locator(mark("number:t:0,0")));
  const east = await center(page.locator(mark("number:t:1,0")));
  const southeast = await center(page.locator(mark("number:t:0,1")));
  assert(east.x > west.x && Math.abs(east.y - west.y) < 1 && southeast.x > west.x && southeast.y > west.y);
  if (process.env.ISLAND_BOARD_PROOF) await page.locator(board).screenshot({ path: process.env.ISLAND_BOARD_PROOF });

  await expectPick(page, () => page.locator(target("vertex", "v:-2,2")).tap(), "vertex", "v:-2,2");
  const a = await center(page.locator(target("vertex", "v:0,2")));
  const b = await center(page.locator(target("vertex", "v:1,1")));
  await page.touchscreen.tap((a.x + b.x) / 2, (a.y + b.y) / 2);
  const alternatives = page.getByRole("group", { name: "选择落点", exact: true });
  await alternatives.waitFor();
  const first = page.locator('[data-numbered="true"]').filter({ hasText: /^1$/ });
  const chosen = await first.getAttribute("data-pick-id");
  await expectPick(page, () => alternatives.getByRole("button").first().tap(), "vertex", chosen);

  await page.evaluate(() => window.showChoices("edge"));
  await expectPick(page, () => page.locator(target("edge", "e:0,2/1,1")).tap(), "edge", "e:0,2/1,1");
  await page.evaluate(() => window.showChoices("tile"));
  await expectPick(page, () => page.locator(target("tile", "t:0,0")).tap(), "tile", "t:0,0");
  await expectPick(page, () => page.touchscreen.tap(west.x + (east.x - west.x) * 0.34, west.y), "tile", "t:0,0");
  await expectPick(page, () => page.locator(target("tile", "t:1,-1")).press("Enter"), "tile", "t:1,-1");
  await page.locator(target("tile", "t:1,-1")).blur();
  const pivot = await center(page.locator(stage));
  const touches = await page.context().newCDPSession(page);
  const countBeforeGestures = await page.evaluate(() => window.picks.length);
  const spacing = async () => {
    const west = await center(page.locator(mark("number:t:0,0")));
    const east = await center(page.locator(mark("number:t:1,0")));
    return east.x - west.x;
  };
  const initialSpacing = await spacing();
  const baseCanvas = await page.locator(canvas).boundingBox();
  async function verifyAlignment() {
    const movedCanvas = await page.locator(canvas).boundingBox();
    const token = await center(page.locator(mark("number:t:0,0")));
    const ratio = movedCanvas.width / baseCanvas.width;
    assert(Math.abs(token.x - (movedCanvas.x + (west.x - baseCanvas.x) * ratio)) < 1.5);
    assert(Math.abs(token.y - (movedCanvas.y + (west.y - baseCanvas.y) * ratio)) < 1.5);
  }
  await touches.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ id: 1, x: pivot.x - 22, y: pivot.y }, { id: 2, x: pivot.x + 22, y: pivot.y }],
  });
  await touches.send("Input.dispatchTouchEvent", {
    type: "touchMove", touchPoints: [{ id: 1, x: pivot.x - 49, y: pivot.y }, { id: 2, x: pivot.x + 49, y: pivot.y }],
  });
  await touches.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await frames(page);
  await verifyAlignment();
  assert(await spacing() > initialSpacing * 1.5, "pinching must zoom the board");
  const initialCenter = await center(page.locator(mark("number:t:0,0")));
  await touches.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pivot.x, y: pivot.y }] });
  await touches.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: pivot.x + 32, y: pivot.y + 17 }] });
  await touches.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await frames(page);
  const moved = await center(page.locator(mark("number:t:0,0")));
  await verifyAlignment();
  assert(moved.x - initialCenter.x > 20 && moved.y - initialCenter.y > 10, "drag must pan the zoomed board");
  assert.equal(await page.evaluate(() => window.picks.length), countBeforeGestures);
  await page.getByRole("button", { name: "复位视角" }).tap();
  await expect.poll(async () => Math.abs(await spacing() - initialSpacing), {
    message: "reset must restore the original distance between number tokens after a pan", timeout: 3000,
  }).toBeLessThan(1);

  // Panning/zooming a stationary orthographic scene should use the compositor between gestures.
  const draws = await page.locator(stage).evaluate(async element => {
    await new Promise(resolve => setTimeout(resolve, 300));
    const before = window.boardDraws;
    for (let frame = 0; frame < 12; frame++) {
      element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: frame % 2 ? 2 : -2 }));
      await new Promise(requestAnimationFrame);
    }
    return window.boardDraws - before;
  });
  assert.equal(draws, 0, "camera motion must not redraw scene geometry on every frame");
  const traveler = page.locator(mark("traveler"));
  const terrains = new Map(map.tiles.map((tile) => [tile.terrain, tile.id]));
  const seen = new Set();
  for (const [terrain, id] of terrains) {
    await page.evaluate((id) => window.moveTraveler(id), id);
    await frames(page);
    const position = await center(traveler);
    assert(position.x > 0 && position.x < 360, `traveler must fit on ${terrain}`);
    seen.add(`${position.x},${position.y}`);
  }
  assert.equal(seen.size, 6);

  await page.setViewportSize({ width: 430, height: 860 });
  await frames(page);
  const resized = await page.locator(canvas).evaluate((element) => [element.width, element.clientWidth]);
  assert(resized[1] > width[1] && resized[1] <= 430 && resized[0] <= resized[1] * 1.75);
  await expectPick(page, () => page.locator(target("tile", "t:0,0")).tap(), "tile", "t:0,0");

  const oldCanvas = await page.locator(canvas).elementHandle();
  await page.locator(canvas).evaluate((element) => element.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
  await page.getByRole("status").filter({ hasText: "已回到 2D" }).waitFor();
  assert.equal(await oldCanvas.evaluate((element) => element.isConnected), false);
  await expectPick(page, () => page.locator('.island-svg [data-tile-id="t:0,0"] polygon').first().tap(), "tile", "t:0,0");
  await showThree(page);
  await page.getByRole("button", { name: "2D", exact: true }).tap();
  assert.equal(await page.locator("canvas").count(), 0);

  const dense = await browser.newPage(mobile);
  await dense.goto(url + "?map=house_37_v1");
  const denseSvg = dense.locator(".island-svg");
  assert.equal(await denseSvg.locator("[data-tile-id]").count(), 37);
  const denseSite = denseSvg.locator(".vertex-choice").nth(15);
  const denseId = await denseSite.getAttribute("data-vertex-id");
  await expectPick(dense, () => denseSite.tap(), "vertex", denseId);
  await dense.getByRole("button", { name: "放大棋盘" }).tap();
  await dense.getByRole("button", { name: "复位视角" }).tap();
  await dense.setViewportSize({ width: 740, height: 360 });
  await frames(dense);
  const denseBox = await denseSvg.boundingBox();
  assert(denseBox.height < 305, "landscape map and controls should fit a short phone screen");
  await expectPick(dense, () => denseSite.tap(), "vertex", denseId);
  await dense.evaluate(() => window.showChoices("edge"));
  const denseRoad = denseSvg.locator(".edge-choice").nth(16);
  const denseRoadId = await denseRoad.getAttribute("data-edge-id");
  await expectPick(dense, () => denseRoad.tap(), "edge", denseRoadId);
  await dense.close();
  const blocked = await browser.newPage({ ...mobile, viewport: { width: 430, height: 860 } });
  await blocked.route("**/glb/terrain_ore.glb", (request) => request.abort());
  await blocked.goto(url);
  await blocked.getByRole("button", { name: "3D", exact: true }).tap();
  await blocked.getByRole("status").filter({ hasText: "已回到 2D" }).waitFor();
  assert.equal(await blocked.locator("canvas").count(), 0);
  assert.deepEqual(errors, []);
  console.log("360 and 430 CSS px: 15 original GLBs, readable marks, stable tile/edge/vertex IDs, touch disambiguation, pinch, pan, reset and idle rendering passed.");
  console.log("2D: direct and ambiguous touch selection, candidate list, full-map pinch, pan and reset passed; 37 tiles checked at 360 × 740 and 740 × 360.");
  console.log("WebGL loss and blocked GLB at 430 CSS px returned to the SVG board.");
} finally {
  await browser?.close();
  await server.close();
  rmSync(cacheDir, { recursive: true, force: true });
}
