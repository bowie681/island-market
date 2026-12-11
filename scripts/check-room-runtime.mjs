import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chooseAction, chooseDiscard } from "../src/game/strategy.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const { maps } = JSON.parse(await readFile(new URL("../island-maps.json", import.meta.url), "utf8"));
const seatCount = Number(process.env.ISLAND_TEST_SEATS ?? 4);
if (![4, 5, 6, 7, 8].includes(seatCount)) throw Error("ISLAND_TEST_SEATS must be 4–8");
const rule = seatCount === 4 ? "base_4" : seatCount <= 6 ? "paired_2025" : "house_37_v1";
const candidates = maps.filter(map => map.rulesId === rule);
async function unusedPort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const external = process.env.ISLAND_TEST_ORIGIN;
const port = external ? undefined : await unusedPort();
const origin = external ? new URL(external).origin : "http://127.0.0.1:" + port;
if (external && !origin.startsWith("https://")) throw new Error("Use HTTPS for an external test table.");
const store = external ? null : await mkdtemp(join(tmpdir(), "island-runtime-"));
const times = [], syncTimes = [], frameSizes = [];
let processUnderTest, firstReopenMs, recoveryChecked = false;

async function until(read, label, timeout = 8000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(5);
  }
  throw new Error("Timed out waiting for " + label);
}
async function startRuntime() {
  processUnderTest = spawn(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", "0", "--persist-to", store, "--no-show-interactive-dev-session", "--log-level", "error",
  ], { cwd: root, detached: true, stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline && processUnderTest.exitCode === null) {
    try { if ((await fetch(origin)).ok) return; } catch { /* Worker is starting. */ }
    await delay(70);
  }
  throw new Error("Could not start the test Worker. Run npm run build first.");
}
async function stopRuntime() {
  if (!processUnderTest || processUnderTest.exitCode !== null || processUnderTest.signalCode) return;
  const closed = once(processUnderTest, "exit");
  process.kill(-processUnderTest.pid, "SIGTERM");
  await closed;
}
async function post(path, body) {
  const res = await fetch(origin + path, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(res.status, 201);
  return { ...await res.json(), cookie: res.headers.get("set-cookie").split(";")[0] };
}
function connect(room, member, pendingIds = []) {
  const t0 = performance.now();
  const url = origin.replace(/^http/, "ws") + "/api/rooms/" + room.roomCode + "/ws" + (member ? "" : "?view=public");
  const ws = new WebSocket(url, { headers: { Origin: origin, ...(member ? { Cookie: member.cookie } : {}) } });
  const peer = { ws, view: null, sync: null, syncMs: 0, receipts: new Map() };
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", tabId: member ? "seat-" + member.seatId : "screen", gameId: room.gameId, pendingIds }));
  ws.onmessage = ({ data }) => {
    const at = performance.now();
    const msg = JSON.parse(data);
    if (msg.type === "receipt") peer.receipts.set(msg.receipt.id, { receipt: msg.receipt, at });
    if (msg.type === "sync") { peer.sync = msg; peer.syncMs = at - t0; }
    if (msg.view) {
      peer.view = msg.view;
      frameSizes.push(Buffer.byteLength(data));
      ws.send(JSON.stringify({ type: "seen", version: msg.view.version }));
    }
  };
  return peer;
}
async function attach(room, members, pendingRoll) {
  const peers = [...members, null].map((member, i) => connect(room, member, i === 0 && pendingRoll ? [pendingRoll.id] : []));
  await Promise.all(peers.map(peer => until(() => peer.sync, "initial snapshot")));
  return peers;
}
function close(peers) { peers.forEach(peer => peer.ws.close()); }
async function command(peer, msg, sample = true) {
  const start = performance.now();
  peer.ws.send(JSON.stringify(msg));
  const { receipt, at } = await until(() => peer.receipts.get(msg.id), msg.action.type);
  if (sample && receipt.ok) times.push(at - start);
  return receipt;
}
const withoutClock = ({ serverNow, ...view }) => view;
async function runRoom(map) {
  const room = await post("/api/rooms", { name: "甲", mapId: map.id, ...(seatCount === 4 ? {} : { seatCount }) });
  const members = [room];
  for (const name of ["乙", "丙", "丁", "戊", "己", "庚", "辛"].slice(0, seatCount - 1)) {
    members.push(await post("/api/rooms/" + room.roomCode + "/join", { name, invite: room.invite }));
  }
  let peers = await attach(room, members);
  const denied = new Set();
  let lastTurn = 0;
  try {
    while (times.length < 210) {
      const board = peers.at(-1).view;
      if (board.phase === "finished") break;
      const seat = board.phase === "discard" ? board.discarding[0] : board.actor ?? 0;
      const actor = peers[seat];
      await until(() => actor.view.version >= board.version, "acting player's current view");
      const view = actor.view;
      if (lastTurn !== view.turn) { denied.clear(); lastTurn = view.turn; }
      const spot = map.checks.openingExample[view.setupStep];
      let action;
      if (view.phase === "lobby") action = { type: "start" };
      else if (view.phase === "setup-settlement") action = { type: "place-settlement", vertexId: spot.vertexId };
      else if (view.phase === "setup-road") action = { type: "place-road", edgeId: spot.roadEdgeId };
      else if (view.phase === "discard") action = { type: "discard", requestId: view.you.actions.discard.id, cards: chooseDiscard(view) };
      else action = chooseAction(view, denied);
      const msg = { type: "command", id: randomUUID(), gameId: room.gameId, phaseId: view.phaseId, action };
      const receipt = await command(actor, msg);
      if (!receipt.ok) {
        assert.equal(receipt.error, "bank-unavailable");
        const key = action.cardId ?? (action.give + ":" + action.want);
        assert(!denied.has(key));
        denied.add(key);
        continue;
      }
      await until(() => peers.at(-1).view.version >= receipt.version, "public board after command");
      if (!recoveryChecked && action.type === "roll") {
        await Promise.all(peers.map(peer => until(() => peer.view.version === receipt.version, "all seats before restart")));
        const before = peers.map(peer => withoutClock(peer.view));
        close(peers);
        if (!external) {
          await stopRuntime();
          await startRuntime();
        }
        peers = await attach(room, members, msg);
        firstReopenMs = peers[0].syncMs;
        assert.deepEqual(peers.map(peer => withoutClock(peer.view)), before);
        assert.deepEqual(peers[0].sync.receipts, [receipt]);
        assert.deepEqual(await command(peers[0], msg, false), receipt);
        for (let i = 0; i < 20; i++) {
          peers[0].ws.close();
          peers[0] = connect(room, room);
          await until(() => peers[0].sync, "reconnecting to original seat");
          assert.deepEqual(withoutClock(peers[0].view), before[0]);
          syncTimes.push(peers[0].syncMs);
        }
        recoveryChecked = true;
      }
    }
  } finally { close(peers); }
}
async function resumeComputerOpening() {
  const map = maps.find(map => map.rulesId === "base_4");
  const room = await post("/api/rooms", { name: "独自试玩", mapId: map.id, practice: true });
  let peers = await attach(room, [room]);
  try {
    for (const type of ["place-settlement", "place-road"]) {
      const actor = peers[0];
      const view = actor.view;
      const spot = view.you.actions;
      const action = type === "place-settlement" ? { type, vertexId: spot.settlements[0] } : { type, edgeId: spot.roads[0] };
      const reply = await command(actor, { type: "command", id: randomUUID(), gameId: room.gameId, phaseId: view.phaseId, action }, false);
      assert(reply.ok);
      await until(() => actor.view.version >= reply.version, "human opening placement");
    }
    assert.equal(peers[0].view.actor, 1);
    close(peers);
    await stopRuntime();
    await startRuntime();
    peers = await attach(room, [room]);
    await until(() => peers[0].view.actor === 0 && peers[0].view.setupStep === 7, "computers to resume the snake opening", 25000);
    assert.equal(peers[0].view.phase, "setup-settlement");
    assert.equal(Object.keys(peers[0].view.buildings).length, 7);
    assert.equal(Object.keys(peers[0].view.roads).length, 7);
  } finally { close(peers); }
}

function p95(samples) {
  return Number([...samples].sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1].toFixed(2));
}
try {
  if (!external) await startRuntime();
  for (let i = 0; times.length < 210; i++) await runRoom(candidates[i % candidates.length]);
  assert(recoveryChecked);
  if (!external) await resumeComputerOpening();
  console.log(JSON.stringify({
    seatCount, successfulCommands: times.length, commandReceiptP95Ms: p95(times),
    foregroundSocketSessions: syncTimes.length, socketToPrivateSnapshotP95Ms: p95(syncTimes),
    firstReopenMs: Number(firstReopenMs.toFixed(2)), viewFrameP95Bytes: p95(frameSizes),
    recoveredSameRollAndAllViews: seatCount + 1, ...(seatCount === 4 ? { recoveredSameRollAndAllFiveViews: true } : {}),
    restartedLocalWorker: !external, resumedComputerOpening: !external,
  }, null, 2));
} finally {
  if (store) {
    await stopRuntime();
    await rm(store, { recursive: true, force: true });
  }
}
