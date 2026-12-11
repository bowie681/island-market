import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { chooseAction, chooseDiscard } from "../test/table-strategy.ts";
import { createTestTable, maps, openingAction, openTablePeers, synchronized } from "./room-test-client.mjs";
import { withLocalRoomService } from "./local-room-service.mjs";

const sizes = (process.env.ISLAND_ROOM_COUNTS ?? "1,10,100").split(",").map(Number);
if (!sizes.every(n => Number.isInteger(n) && n >= 1 && n <= 100)) throw Error("Room count must be 1–100");
const map = maps.find(item => item.rulesId === "house_37_v1");
const p = (values, fraction) => Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1].toFixed(2));
async function parallel(items, width, act) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, width) }, async () => {
    while (next < items.length) { const i = next++; await act(items[i], i); }
  }));
}
async function countRows(store) {
  const rows = { rooms: 0, members: 0, events: 0, receipts: 0, memberTabs: 0 };
  for (const item of await readdir(store, { recursive: true })) {
    if (!item.endsWith(".sqlite")) continue;
    const db = new DatabaseSync(join(store, item), { readOnly: true });
    try {
      if (!db.prepare("select 1 from sqlite_schema where name = 'receipts'").get()) continue;
      for (const [key, table] of Object.entries({ rooms: "room", members: "members", events: "events", receipts: "receipts", memberTabs: "member_tabs" })) {
        rows[key] += Number(db.prepare("select count(*) as n from " + table).get().n);
      }
    } finally { db.close(); }
  }
  return rows;
}
function audit(room) {
  const screen = room.peers.at(-1).view;
  const { serverNow, viewer, ...publicFields } = screen;
  assert.equal(viewer, "public");
  assert.equal(screen.gameId, room.table.gameId);
  assert.equal(screen.seats.length, 8);
  for (const [idx, peer] of room.peers.slice(0, -1).entries()) {
    const { you, viewer: role, serverNow: time, ...board } = peer.view;
    assert.equal(role, "player");
    assert.equal(you.seatId, idx);
    assert.equal(Object.values(you.hand).reduce((a, b) => a + b), screen.seats[idx].resourceCount);
    assert.equal(you.development.length, screen.seats[idx].developmentCount);
    assert.deepEqual(board, publicFields);
  }
  for (const seat of screen.seats) {
    assert(!("hand" in seat) && !("development" in seat));
  }
  for (const privateField of ["bank", "deck", "you", "rng", "developmentDeck"]) assert(!(privateField in screen));
}
async function run(size, origin, store) {
  const rooms = Array.from({ length: size }, () => ({ peers: [], denied: new Set(), opportunity: null }));
  const setupTimes = [], actionTimes = [], pacedTimes = [], reconnectTimes = [], frameSizes = [];
  let legalDeclines = 0;
  const measureFrame = bytes => frameSizes.push(bytes);
  async function advance(room, times) {
    const board = room.peers.at(-1).view;
    const id = board.phase === "discard" ? board.discarding[0] : board.actor ?? 0;
    const actor = room.peers[id];
    const view = await actor.version(board.version);
    if (room.opportunity !== view.phaseId) { room.opportunity = view.phaseId; room.denied.clear(); }
    const spot = openingAction(view, map);
    const action = spot ?? (view.phase === "discard"
      ? { type: "discard", requestId: view.you.actions.discard.id, cards: chooseDiscard(view) }
      : chooseAction(view, room.denied));
    const { receipt, ms } = await actor.submit(action);
    if (!receipt.ok) {
      assert.equal(receipt.error, "bank-unavailable");
      const key = action.cardId ?? (action.give + ":" + action.want);
      assert(!room.denied.has(key));
      room.denied.add(key); legalDeclines++;
      return false;
    }
    times.push(ms);
    await room.peers.at(-1).version(receipt.version);
    return true;
  }
  try {
    await parallel(rooms, 6, async room => {
      room.table = await createTestTable(origin, { mapId: map.id, seatCount: 8 }, 8);
      room.peers = await openTablePeers(room.table, [], measureFrame);
      audit(room);
    });
    assert.equal(new Set(rooms.map(r => r.table.gameId)).size, size);
    await Promise.all(rooms.map(async room => {
      while (["lobby", "setup-settlement", "setup-road"].includes(room.peers.at(-1).view.phase)) await advance(room, setupTimes);
      let completed = 0;
      const target = Math.max(12, Math.ceil(210 / size));
      while (completed < target && room.peers.at(-1).view.phase !== "finished") if (await advance(room, actionTimes)) completed++;
      await synchronized(room.peers, room.peers.at(-1).view.version);
      audit(room);
    }));
    // At 100 live tables also sample a specified arrival rate, apart from the simultaneous burst.
    if (size === 100) {
      const base = performance.now();
      await Promise.all(rooms.map(async (room, index) => {
        for (let round = 0; round < 3; round++) {
          await delay(Math.max(0, base + round * 4_000 + index * 40 - performance.now()));
          while (!await advance(room, pacedTimes)) { /* The bank may legally decline a trade. */ }
        }
        await synchronized(room.peers, room.peers.at(-1).view.version);
        audit(room);
      }));
    }
    await parallel(rooms, 8, async room => {
      const prior = room.peers.map(({ view: { serverNow, ...rest } }) => rest);
      room.peers.forEach(peer => peer.close());
      room.peers = await openTablePeers(room.table, [], measureFrame);
      assert.deepEqual(room.peers.map(({ view: { serverNow, ...rest } }) => rest), prior);
      reconnectTimes.push(...room.peers.slice(0, -1).map(peer => peer.syncMs));
      audit(room);
    });
    const rows = await countRows(store);
    const applied = setupTimes.length + actionTimes.length + pacedTimes.length;
    assert.equal(rows.rooms, size);
    assert.equal(rows.members, 8 * size);
    assert.equal(rows.events, applied + 8 * size);
    assert.equal(rows.receipts, applied + legalDeclines);
    return { rooms: size, simultaneousSockets: size * 9, appliedCommands: applied,
      setupCommands: setupTimes.length, regularCommands: actionTimes.length, recognizedDeclines: legalDeclines,
      setupAckP95Ms: p(setupTimes, .95), regularAckP50Ms: p(actionTimes, .5), regularAckP95Ms: p(actionTimes, .95),
      ...(pacedTimes.length ? { pacedCommands: pacedTimes.length, scheduledCommandsPerSecond: 25, pacedAckP95Ms: p(pacedTimes, .95) } : {}),
      reconnectedPlayers: reconnectTimes.length, reconnectBurstTables: Math.min(8, size), privateSyncP95Ms: p(reconnectTimes, .95),
      snapshotsReceived: frameSizes.length, viewFrameP95Bytes: p(frameSizes, .95), retainedSQLiteRows: rows,
      acceptedGameCommandBaseRowsWritten: applied * 3, scope: "local workerd; eight players and one public screen per room" };
  } finally { for (const room of rooms) for (const peer of room.peers) peer.close(); }
}
const results = [];
for (const size of sizes) {
  const result = await withLocalRoomService(({ origin, store }) => run(size, origin, store));
  console.log(JSON.stringify(result));
  results.push(result);
}
if (process.env.ISLAND_SCALE_REPORT) await writeFile(process.env.ISLAND_SCALE_REPORT, JSON.stringify(results, null, 2) + "\n");
