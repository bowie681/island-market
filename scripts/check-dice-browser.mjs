import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const server = await createServer({ root, configFile: false, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  await server.listen();
  const url = "http://127.0.0.1:" + server.httpServer.address().port + "/test/assets/dice.html";
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (!existsSync(chromium.executablePath()) && existsSync(macChrome) ? macChrome : undefined);
  browser = await chromium.launch({ executablePath, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 360, height: 700 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('.island-dice[data-view="3d"]', { timeout: 25_000 });
  const button = page.getByRole("button", { name: "投骰", exact: true });
  const bounds = await button.boundingBox();
  await page.mouse.move(bounds.x + 60, bounds.y + 30);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 105, bounds.y + 17, { steps: 4 });
  assert.equal(await button.getAttribute("data-pressed"), "true");
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.submissions), 1);

  const images = [];
  for (let left = 1; left <= 6; left++) {
    for (let right = 1; right <= 6; right++) {
      await page.evaluate(([a, b]) => window.showRoll([a, b], false), [left, right]);
      await page.waitForSelector('.island-dice[data-motion="rolling"]');
      assert.equal(await page.getByTestId("roll-total").innerText(), "滚动中");
      assert.equal(await page.getByRole("status").innerText(), "正在投骰…");
      await page.waitForSelector('.island-dice[data-motion="rest"]');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.getByRole("status").innerText(), left + " + " + right + " = " + (left + right));
      images.push((await page.locator(".island-dice__canvas").screenshot()).toString("base64"));
    }
  }
  // Read the real WebGL screenshots in an independent 2D canvas. Each camera half must have six distinct faces.
  // The final left face must be identical for every right outcome, and vice versa.
  const signatures = await page.evaluate(async pngs => {
    const results = [];
    for (const png of pngs) {
      const img = new Image();
      img.src = "data:image/png;base64," + png;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const bytes = ctx.getImageData(0, 0, img.width, img.height).data;
      const sums = [2166136261, 2166136261];
      for (let pixel = 0; pixel < img.width * img.height; pixel++) {
        const half = pixel % img.width < img.width / 2 ? 0 : 1;
        for (let c = 0; c < 3; c++) sums[half] = Math.imul(sums[half] ^ (bytes[pixel * 4 + c] >> 3), 16777619);
      }
      results.push(sums);
    }
    return results;
  }, images);
  const leftFaces = new Set();
  const rightFaces = new Set();
  for (let i = 0; i < 6; i++) {
    const left = new Set(signatures.slice(6*i, 6*i+6).map(pair => pair[0]));
    const right = new Set(signatures.filter((_, index) => index % 6 === i).map(pair => pair[1]));
    assert.equal(left.size, 1, "left die depends on its neighbor");
    assert.equal(right.size, 1, "right die depends on its neighbor");
    leftFaces.add([...left][0]); rightFaces.add([...right][0]);
  }
  assert.equal(leftFaces.size, 6); assert.equal(rightFaces.size, 6);
  await page.evaluate(() => window.showRoll([1, 5], true));
  await page.getByText("1 + 5 = 6", { exact: true }).waitFor();
  assert.equal(await page.locator(".island-dice").getAttribute("data-motion"), "rest");
  if (process.env.ISLAND_DICE_PROOF) {
    const sheet = await browser.newPage({ viewport: { width: 720, height: 410 }, deviceScaleFactor: 1 });
    const examples = images.filter((_, i) => Math.floor(i / 6) + i % 6 === 5);
    await sheet.setContent('<body style="margin:0;padding:14px;background:#f1f4ef;font:16px system-ui;color:#243d33"><main style="display:grid;grid-template-columns:1fr 1fr;gap:7px">' +
      examples.map((im, i) => '<figure style="margin:0;text-align:center"><img style="width:100%;display:block" src="data:image/png;base64,' + im + '"><figcaption>' +
        (i + 1) + ' + ' + (6 - i) + '</figcaption></figure>').join("") + "</main>");
    await sheet.locator("main").screenshot({ path: path.resolve(process.env.ISLAND_DICE_PROOF) });
    await sheet.close();
  }
  const flat = await browser.newPage({ viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true });
  await flat.route("**/glb/*.glb", route => route.abort());
  await flat.goto(url);
  await flat.getByRole("button", { name: "使用三维骰子" }).waitFor();
  const touchPad = flat.getByRole("button", { name: "投骰", exact: true });
  const touchBounds = await touchPad.boundingBox();
  const x = touchBounds.x + touchBounds.width / 2;
  const y = touchBounds.y + touchBounds.height / 2;
  const cdp = await flat.context().newCDPSession(flat);
  const touch = (type, touchPoints = []) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x, y }]);
  await touch("touchMove", [{ x, y: y - 55 }]);
  await touch("touchCancel");
  assert.equal(await flat.evaluate(() => window.submissions), 0);
  await touch("touchStart", [{ x, y }]);
  const initialY = (await flat.locator(".island-dice__flat img").first().boundingBox()).y;
  await touch("touchMove", [{ x, y: y - 55 }]);
  await flat.waitForFunction(top => document.querySelector(".island-dice__flat img").getBoundingClientRect().y < top - 16, initialY);
  await touch("touchMove", [{ x, y: y + touchBounds.height }]);
  assert.equal(await flat.evaluate(() => window.submissions), 0);
  await touch("touchEnd");
  assert.equal(await flat.evaluate(() => window.submissions), 1);

  const phone = await browser.newPage({ hasTouch: true, reducedMotion: "reduce" });
  await phone.addInitScript(() => {
    window.permissionAnswer = "denied";
    DeviceMotionEvent.requestPermission = async () => window.permissionAnswer;
    window.hits = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer) window.hits++;
      return start.apply(this, args);
    };
  });
  await phone.goto(url);
  const enable = phone.getByRole("button", { name: "摇手机投骰" });
  await enable.tap();
  await phone.getByText("运动权限未开启", { exact: false }).waitFor();
  await phone.evaluate(() => { window.permissionAnswer = "granted"; });
  await enable.tap();
  await phone.getByText("摇动手机，停稳投骰", { exact: true }).waitFor();
  const motion = x => phone.evaluate(x => window.dispatchEvent(new DeviceMotionEvent("devicemotion", {
    acceleration: { x, y: 0, z: 0 },
  })), x);
  await motion(12);
  await phone.waitForTimeout(550);
  assert.equal(await phone.evaluate(() => window.submissions), 0, "one jolt must not throw");
  for (const x of [12, -12, 12, -12, 12, -12, 12]) {
    await motion(x);
    await phone.waitForTimeout(100);
  }
  assert.equal(await phone.evaluate(() => window.submissions), 0, "still shaking");
  assert.ok(await phone.evaluate(() => window.hits) > 0, "rattle before settling, even with reduced motion");
  await phone.getByRole("button", { name: "关闭骰子音效" }).tap();
  const hitsBeforeMute = await phone.evaluate(() => window.hits);
  for (const x of [-12, 12, -12]) await motion(x);
  assert.equal(await phone.evaluate(() => window.hits), hitsBeforeMute, "muted shaking must be silent");
  await enable.tap();
  await phone.waitForTimeout(550);
  assert.equal(await phone.evaluate(() => window.submissions), 0, "disabling cancels the armed throw");
  await enable.tap();
  await phone.getByText("摇动手机，停稳投骰", { exact: true }).waitFor();
  for (const x of [12, -12, 12, 0]) await motion(x);
  await phone.waitForFunction(() => window.submissions === 1);
  await phone.waitForTimeout(550);
  assert.equal(await phone.evaluate(() => window.submissions), 1, "settling throws once");
  const reduced = await browser.newPage({ reducedMotion: "reduce" });
  const downloads = [];
  reduced.on("request", r => { if (r.url().includes("/glb/")) downloads.push(r.url()); });
  await reduced.goto(url);
  const accessible = reduced.getByRole("button", { name: "投骰", exact: true });
  await accessible.focus(); await accessible.press("Enter");
  assert.equal(await reduced.evaluate(() => window.submissions), 1);
  assert.equal(downloads.length, 0);
  assert.deepEqual(errors, []);
  console.log("36 outcomes, mouse and touch drags, cancellation, motion permission, shake sound, one throw on settling, silent resume, 2D fallback and keyboard roll passed.");
} finally {
  await browser?.close();
  await server.close();
}
