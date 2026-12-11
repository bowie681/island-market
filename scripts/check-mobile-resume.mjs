import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium, devices, webkit } from "@playwright/test";
import { createTestTable, maps, openingAction, openTablePeers, synchronized } from "./room-test-client.mjs";
import { withLocalRoomService } from "./local-room-service.mjs";

const map = maps.find(map => map.rulesId === "house_37_v1");
const repetitions = Number(process.env.ISLAND_RESUME_RUNS ?? 20);
assert(Number.isSafeInteger(repetitions) && repetitions > 0);
const p95 = a => Math.round([...a].sort((x, y) => x - y)[Math.ceil(a.length * .95) - 1]);
const profiles = [
  { name: "Chromium Android profile", engine: chromium, options: { channel: "chrome", executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }, profile: devices["Pixel 7"], width: 360 },
  { name: "WebKit iPhone profile", engine: webkit, options: {}, profile: devices["iPhone 13"], width: 390 },
];
async function rehearse(origin, settings) {
  const table = await createTestTable(origin, { mapId: map.id, seatCount: 8 }, 8);
  const peers = await openTablePeers(table);
  let expected;
  try {
    do {
      const screen = peers.at(-1).view;
      const actor = peers[screen.actor ?? 0];
      await actor.version(screen.version);
      const action = openingAction(actor.view, map) ?? { type: "roll" };
      const { receipt } = await actor.submit(action);
      assert(receipt.ok, receipt.error);
      await synchronized(peers, receipt.version);
    } while (!peers[0].view.roll);
    expected = peers[0].view;
    assert.equal(Object.keys(expected.buildings).length, 16);
  } finally { peers.forEach(peer => peer.close()); }
  const browser = await settings.engine.launch(settings.options);
  try {
    const context = await browser.newContext({
      ...settings.profile, viewport: { width: settings.width, height: 800 }, reducedMotion: "reduce",
    });
    const [name, value] = table.members[0].cookie.split("=");
    await context.addCookies([{ name, value, url: origin, httpOnly: true, secure: origin.startsWith("https:"), sameSite: "Lax" }]);
    const page = await context.newPage();
    const syncs = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string" || payload[0] !== "{") return;
      const msg = JSON.parse(payload);
      if (msg.type === "sync") syncs.push(msg);
    }));
    const pause = page.getByRole("button", { name: "暂停对局" });
    async function ready(prior) {
      await page.locator('.connection-status[data-ready="true"]').waitFor({ timeout: 12000 });
      await page.getByRole("group", { name: "我的资源速览" }).waitFor({ timeout: 12000 });
      assert(await pause.isEnabled());
      assert(syncs.length > prior, "The browser must receive a new authoritative snapshot");
      const { view, control } = syncs.at(-1);
      assert.equal(control.write, true);
      const { serverNow, ...observed } = view;
      const { serverNow: previous, ...wanted } = expected;
      assert.deepEqual(observed, wanted);
      assert.equal(await page.getByTestId("deadline").getAttribute("data-deadline-at"), String(expected.deadlineAt));
    }
    await page.goto(origin + "/room/" + table.roomCode);
    await ready(0);
    const reload = [], network = [];
    for (let i = 0; i < repetitions; i++) {
      let initial = syncs.length;
      let start = performance.now();
      await page.reload({ waitUntil: "commit" });
      await ready(initial);
      reload.push(performance.now() - start);
      initial = syncs.length;
      await context.setOffline(true);
      await page.locator('.connection-status[data-ready="false"]').waitFor({ timeout: 6000 });
      assert.equal(await pause.isEnabled(), false);
      start = performance.now();
      await context.setOffline(false);
      await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await ready(initial);
      network.push(performance.now() - start);
    }
    await pause.click();
    await page.getByRole("button", { name: "继续对局" }).click();
    await pause.waitFor();
    assert.deepEqual(errors, []);
    return { browser: settings.name, widthCssPx: settings.width, seats: 8, reloadSamples: repetitions,
      reloadToPrivateUsableP95Ms: p95(reload), networkSamples: repetitions, onlineToPrivateUsableP95Ms: p95(network),
      sameBoardHandRollAndDeadline: true, verifiedPauseAndResume: true };
  } finally { await browser.close(); }
}
async function run(origin) {
  const results = [];
  for (const profile of profiles) {
    const result = await rehearse(origin, profile);
    results.push(result);
    console.log(JSON.stringify(result));
  }
  if (process.env.ISLAND_MOBILE_REPORT) await writeFile(process.env.ISLAND_MOBILE_REPORT, JSON.stringify({ origin, results }, null, 2) + "\n");
}
const external = process.env.ISLAND_TEST_ORIGIN;
if (external) {
  const url = new URL(external);
  assert.equal(url.protocol, "https:");
  await run(url.origin);
} else await withLocalRoomService(({ origin }) => run(origin));
