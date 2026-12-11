import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createTestTable, maps, openingAction, openTablePeers, synchronized } from "./room-test-client.mjs";

const [mode, origin, file, scenario = "legacy"] = process.argv.slice(2);
if (!["capture", "verify", "compare"].includes(mode) || !origin || !file || !["legacy", "eight", "numbers"].includes(scenario))
  throw Error("Use capture|compare|verify ORIGIN PRIVATE-CHECKPOINT-FILE [legacy|eight|numbers]");
// Compare every persisted legacy view field, while allowing the new server to add fields.
function legacyFields(old, current) {
  if (Array.isArray(old)) {
    assert(Array.isArray(current));
    assert.equal(current.length, old.length);
    return old.map((item, index) => legacyFields(item, current[index]));
  }
  if (old && typeof old === "object") {
    return Object.fromEntries(Object.keys(old).filter(key => key !== "serverNow").map(key => [key, legacyFields(old[key], current[key])]));
  }
  return current;
}
const map = maps.find(item => item.rulesId === (scenario === "eight" ? "house_37_v1" : "base_4"));
const saved = mode === "capture" ? null : JSON.parse(await readFile(file, "utf8"));
const seatCount = scenario === "legacy" ? 4 : 8;
const config = scenario === "numbers" ? { gameKind: "number-cove", seatCount }
  : { mapId: map.id, ...(scenario === "legacy" ? {} : { seatCount }) };
const table = saved?.table ?? await createTestTable(origin, config, seatCount);
assert.equal(table.origin, origin);
const peers = await openTablePeers(table, saved ? [saved.roll.msg.id] : []);
try {
  if (!saved) {
    let roll;
    while (!roll) {
      const board = peers.at(-1).view;
      const actor = peers[board.actor ?? 0];
      await actor.version(board.version);
      const action = scenario === "numbers" ? (board.phase === "lobby" ? { type: "start" } : { type: "submit-number", value: 7 })
        : openingAction(actor.view, map) ?? { type: "roll" };
      const result = await actor.submit(action);
      assert(result.receipt.ok, result.receipt.error);
      await synchronized(peers, result.receipt.version);
      if (action.type === "roll" || action.type === "submit-number") roll = result;
    }
    const views = peers.map(({ view }) => legacyFields(view, view));
    await writeFile(file, JSON.stringify({ table, roll, views }), { mode: 0o600, flag: "wx" });
    console.log("Captured", table.members.length, "private views, the public view, deadline and a persisted action.");
  } else {
    assert.deepEqual(peers.map((peer, i) => legacyFields(saved.views[i], peer.view)), saved.views);
    assert.deepEqual(peers[0].sync.receipts, [saved.roll.receipt]);
    assert.deepEqual((await peers[0].submit(null, saved.roll.msg)).receipt, saved.roll.receipt);
    console.log("Restored all", peers.length, "views plus the original action receipt and verified deduplication.");
    if (mode === "verify") {
      const next = await peers[0].submit({ type: "pause" });
      assert.equal(next.receipt.ok, true);
      assert.equal(next.receipt.version, saved.roll.receipt.version + 1);
      await synchronized(peers, next.receipt.version);
      const resume = await peers[0].submit({ type: "resume" });
      assert.equal(resume.receipt.ok, true);
      await synchronized(peers, resume.receipt.version);
      assert(peers.every((peer, i) => i === table.members.length || peer.view.you.seatId === i));
      console.log("Pause and resume committed exactly once.");
    }
  }
} finally { peers.forEach(peer => peer.close()); }
