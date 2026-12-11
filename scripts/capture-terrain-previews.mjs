import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const { maps } = JSON.parse(readFileSync(new URL("../island-maps.json", import.meta.url), "utf8"));
const map = maps.find(({ rulesId }) => rulesId === "base_4");
const names = { wood: "林地", brick: "砖丘", wool: "牧场", grain: "麦田", ore: "矿山", desert: "沙漠" };
const radialDistance = ({ q, r }) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
const tiles = [...map.tiles].sort((a, b) => radialDistance(a) - radialDistance(b));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { host: "127.0.0.1", port: 0, watch: null, hmr: false } });
const afterDraw = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function center(locator) {
  const rect = await locator.boundingBox();
  assert(rect);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}
async function assertClear(page, tile, traveler) {
  if (tile.number === null) return;
  const tag = page.locator(`[data-island-position="number:${tile.id}"]`);
  const rect = await tag.boundingBox();
  const point = await center(traveler);
  assert(rect && (point.x < rect.x || point.x > rect.x + rect.width), `Traveler overlaps number in ${tile.terrain}`);
}

let browser;
try {
  await server.listen();
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (!existsSync(chromium.executablePath()) && existsSync(macChrome) ? macChrome : undefined);
  browser = await chromium.launch({ executablePath, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const phone = await browser.newPage({ viewport: { width: 360, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await phone.goto("http://127.0.0.1:" + server.httpServer.address().port + "/test/assets/IslandBoard3D.html");
  await phone.getByRole("button", { name: "3D", exact: true }).tap();
  const stage = phone.locator('.island-board3d[data-status="ready"] .island-board3d__stage');
  await stage.waitFor();
  const traveler = phone.locator('[data-island-position="traveler"]');
  const pictures = [];
  for (const [terrain, name] of Object.entries(names)) {
    const tile = tiles.find(t => t.terrain === terrain);
    await phone.getByRole("button", { name: "复位视角" }).tap();
    await phone.evaluate(id => { window.showChoices("none"); window.moveTraveler(id); }, tile.id);
    await afterDraw(phone);
    await assertClear(phone, tile, traveler);
    const whole = await stage.screenshot({ type: "png" });
    const pivot = await center(traveler);
    for (let i = 0; i < 2; i++) {
      await stage.dispatchEvent("wheel", { clientX: pivot.x, clientY: pivot.y, ctrlKey: true, deltaY: -95 });
    }
    await afterDraw(phone);
    const zoomed = await center(traveler);
    const middle = await center(stage);
    await phone.mouse.move(zoomed.x, zoomed.y);
    await phone.mouse.down();
    await phone.mouse.move(middle.x, middle.y, { steps: 8 });
    await phone.mouse.up();
    await afterDraw(phone);
    await assertClear(phone, tile, traveler);
    const rect = await stage.boundingBox();
    const point = await center(traveler);
    const width = 208, height = 154;
    const x = Math.max(rect.x + 1, Math.min(rect.x + rect.width - width - 1, point.x - width / 2));
    const y = Math.max(rect.y + 1, Math.min(rect.y + rect.height - height - 1, point.y - height / 2));
    const close = await phone.screenshot({ type: "png", clip: { x, y, width, height } });
    pictures.push({ name, number: tile.number, whole: whole.toString("base64"), close: close.toString("base64") });
  }
  const sheet = await browser.newPage({ viewport: { width: 1010, height: 1080 }, deviceScaleFactor: 1 });
  await sheet.setContent(`<meta charset="UTF-8"><style>
    *{box-sizing:border-box}body{margin:0;color:#263f35;background:#f4f1e8;font:16px system-ui,sans-serif}
    main{padding:24px}h1{font-size:26px;margin:0 0 6px}p{margin:0 0 18px;color:#516355}
    section{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}figure{margin:0;padding:10px;border-radius:12px;background:#fffdf7}
    figcaption{font-weight:650;margin-bottom:6px}img{width:100%;display:block;border-radius:6px}.detail{margin-top:5px}
    </style><main><h1>六种地形的盗贼落点</h1><p>初禾原 · 360 像素手机视口。每组上方为整盘，下方为同一位置的放大视图。</p>
    <section>${pictures.map(p => `<figure><figcaption>${p.name} · ${p.number === null ? "无号码" : p.number + " 点"}</figcaption>
    <img src="data:image/png;base64,${p.whole}"><img class="detail" src="data:image/png;base64,${p.close}"></figure>`).join("")}</section></main>`);
  await sheet.locator("main").screenshot({ path: fileURLToPath(new URL("../art/terrain-anchors.png", import.meta.url)) });
  console.log("Six terrain anchors verified at both board scales in a 360 CSS pixel browser. Saved art/terrain-anchors.png.");
} finally {
  await browser?.close();
  await server.close();
}
