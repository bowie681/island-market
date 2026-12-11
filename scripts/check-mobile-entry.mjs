import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium, devices } from "@playwright/test";
import { createTestTable, maps, openTablePeers, openingAction } from "./room-test-client.mjs";
import { withLocalRoomService } from "./local-room-service.mjs";

const profile = { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } };
const p95 = samples => Number([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1].toFixed(2));
async function check(origin) {
  const map = maps.find(map => map.rulesId === "house_37_v1");
  const config = { mapId: map.id, seatCount: 8 };
  const lobby = await createTestTable(origin, config, 1);
  const browser = await chromium.launch({ channel: "chrome" });
  const opening = [], bytes = [], presses = [];
  try {
    for (let i = 0; i < 20; i++) {
      const context = await browser.newContext(profile);
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 60, downloadThroughput: 1_250_000, uploadThroughput: 1_250_000 });
      await page.goto(origin + "/room/" + lobby.roomCode + "?invite=" + lobby.members[0].invite, { waitUntil: "commit" });
      await page.getByLabel("昵称", { exact: true }).fill("测试席");
      assert(await page.getByRole("button", { name: "入座", exact: true }).isEnabled());
      const measured = await page.evaluate(() => {
        const resources = performance.getEntriesByType("resource");
        return { ms: performance.now(), models: resources.some(item => /\.glb($|\?)/.test(item.name)),
          bytes: resources.filter(item => /\.(js|css)($|\?)/.test(item.name)).reduce((sum, item) => sum + item.encodedBodySize, 0) };
      });
      assert.equal(measured.models, false);
      assert(measured.bytes > 0);
      opening.push(measured.ms); bytes.push(measured.bytes);
      await context.close();
    }
    const table = await createTestTable(origin, config, 8);
    const peers = await openTablePeers(table);
    try {
      while (peers.at(-1).view.phase !== "roll") {
        const view = peers.at(-1).view, actor = peers[view.actor ?? 0];
        const current = await actor.version(view.version);
        const action = openingAction(current, map);
        assert(action);
        const result = await actor.submit(action);
        assert(result.receipt.ok);
        await peers.at(-1).version(result.receipt.version);
      }
    } finally { peers.forEach(peer => peer.close()); }
    const context = await browser.newContext({ ...profile, reducedMotion: "no-preference" });
    const [name, value] = table.members[0].cookie.split("=");
    await context.addCookies([{ name, value, url: origin, httpOnly: true, secure: origin.startsWith("https:"), sameSite: "Lax" }]);
    const page = await context.newPage();
    await page.goto(origin + "/room/" + table.roomCode);
    const pad = page.locator(".island-dice__pad:not(:disabled)");
    await page.getByRole("button", { name: "骰盘", exact: true }).tap();
    await pad.waitFor();
    const point = await pad.boundingBox();
    const cdp = await context.newCDPSession(page);
    await pad.evaluate(button => {
      window.islandTouchSamples = [];
      button.addEventListener("pointerdown", event => requestAnimationFrame(() => {
        if (button.dataset.pressed === "true") window.islandTouchSamples.push(performance.now() - event.timeStamp);
      }));
    });
    for (let i = 0; i < 30; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x + point.width/2, y: point.y + point.height/2 }] });
      await page.waitForFunction(count => window.islandTouchSamples.length === count, i + 1);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await page.waitForFunction(() => document.querySelector(".island-dice__pad")?.dataset.pressed === "false");
    }
    presses.push(...await page.evaluate(() => window.islandTouchSamples));
    const report = { origin, coldInvites: opening.length, cacheDisabled: true, linkMbitPerSecond: 10, addedLatencyMs: 60,
      navigationToUsableJoinP95Ms: p95(opening), firstJsCssBodyP95Bytes: p95(bytes), initialModelsFetched: 0,
      touchSamples: presses.length, pointerDownToPressedAtFrameP95Ms: p95(presses), measuredOn: "desktop Chromium mobile profile" };
    console.log(JSON.stringify(report));
    if (process.env.ISLAND_ENTRY_REPORT) await writeFile(process.env.ISLAND_ENTRY_REPORT, JSON.stringify(report, null, 2) + "\n");
  } finally { await browser.close(); }
}
if (process.env.ISLAND_TEST_ORIGIN) {
  const target = new URL(process.env.ISLAND_TEST_ORIGIN);
  assert.equal(target.protocol, "https:");
  await check(target.origin);
} else await withLocalRoomService(({ origin }) => check(origin));
