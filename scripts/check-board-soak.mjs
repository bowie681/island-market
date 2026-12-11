import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, devices } from "@playwright/test";
import { chooseAction, chooseDiscard } from "../src/game/strategy.ts";
import { createTestTable, maps, openingAction, openTablePeers } from "./room-test-client.mjs";
import { withLocalRoomService } from "./local-room-service.mjs";

const duration = Number(process.env.ISLAND_SOAK_MINUTES ?? 20);
assert(duration > 0 && duration <= 60);
await withLocalRoomService(async ({ origin }) => {
  const map = maps.find(map => map.rulesId === "house_37_v1");
  const table = await createTestTable(origin, { mapId: map.id, seatCount: 8 }, 8);
  const peers = await openTablePeers(table);
  let board;
  try {
    const denied = new Set();
    let phase = null;
    for (let i = 0; i < 5000; i++) {
      board = peers.at(-1).view;
      if (board.seats.some(seat => seat.score >= 8) || board.winner) break;
      const actor = peers[board.phase === "discard" ? board.discarding[0] : board.actor ?? 0];
      const view = await actor.version(board.version);
      if (phase !== view.phaseId) { phase = view.phaseId; denied.clear(); }
      const action = openingAction(view, map) ?? (view.phase === "discard"
        ? { type: "discard", requestId: view.you.actions.discard.id, cards: chooseDiscard(view) } : chooseAction(view, denied));
      const { receipt } = await actor.submit(action);
      if (receipt.ok) await peers.at(-1).version(receipt.version);
      else {
        assert.equal(receipt.error, "bank-unavailable");
        const key = action.cardId ?? (action.give + ":" + action.want);
        assert(!denied.has(key)); denied.add(key);
      }
    }
    assert(board.seats.some(seat => seat.score >= 8) || board.winner);
  } finally { peers.forEach(peer => peer.close()); }
  const browser = await chromium.launch({ channel: "chrome", executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"] });
  try {
    const page = await browser.newPage({ ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" });
    const errors = [];
    await page.addInitScript(() => {
      const draw = WebGL2RenderingContext.prototype.drawElementsInstanced;
      window.boardDraws = 0;
      WebGL2RenderingContext.prototype.drawElementsInstanced = function (...args) {
        window.boardDraws++;
        return draw.apply(this, args);
      };
    });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/room/" + table.roomCode + "/screen");
    await page.getByRole("button", { name: "3D", exact: true }).tap();
    const stage = page.locator('.island-board3d[data-status="ready"] .island-board3d__stage');
    await stage.waitFor();
    await stage.scrollIntoViewIfNeeded();
    async function motion() {
      return stage.evaluate(async element => {
        const rect = element.getBoundingClientRect(), frames = [];
        const before = window.boardDraws;
        let previous;
        for (let i = 0; i < 61; i++) {
          const stamp = await new Promise(resolve => requestAnimationFrame(resolve));
          if (previous !== undefined) frames.push(stamp - previous);
          previous = stamp;
          element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true,
            deltaY: i % 2 ? 5 : -5, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }));
        }
        frames.sort((a, b) => a - b);
        return { p95Ms: Number(frames[Math.ceil(frames.length * .95) - 1].toFixed(2)),
          geometryDrawCalls: window.boardDraws - before, frames: frames.length, over50Ms: frames.filter(ms => ms > 50).length };
      });
    }
    const first = await motion();
    const started = performance.now();
    const samples = [first];
    console.log("Started the 37-hex endgame desktop soak.", first);
    while (performance.now() - started < duration * 60_000) {
      await delay(Math.min(22_000, duration * 60_000 - (performance.now() - started)));
      samples.push(await motion());
    }
    const last = await motion();
    assert.deepEqual(errors, []);
    assert.equal(last.geometryDrawCalls, 0, "steady camera gestures should reuse the rendered board");
    const report = { device: process.platform + " Chromium " + browser.version() + ", software rendering, Pixel viewport, 390 CSS px", seconds: Math.round((performance.now() - started) / 1000),
      bursts: samples.length + 1, samples: [...samples, last], publicScore: Math.max(...board.seats.map(seat => seat.score)), buildings: Object.keys(board.buildings).length,
      roads: Object.keys(board.roads).length, initialRafP95Ms: first.p95Ms, finalRafP95Ms: last.p95Ms,
      measurement: "requestAnimationFrame intervals during zoom; software rendering on the test host" };
    console.log(JSON.stringify(report));
    if (process.env.ISLAND_SOAK_REPORT) await writeFile(process.env.ISLAND_SOAK_REPORT, JSON.stringify(report, null, 2) + "\n");
  } finally { await browser.close(); }
});
