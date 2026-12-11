import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";

export const { maps } = JSON.parse(await readFile(new URL("../island-maps.json", import.meta.url), "utf8"));

export async function createTestTable(origin, body, count) {
  async function register(path, payload) {
    const response = await fetch(origin + path, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (response.status !== 201) throw Error("Room registration returned " + response.status + ": " + (await response.text()).slice(0, 120));
    const { roomCode, gameId, invite, seatId } = await response.json();
    return { roomCode, gameId, invite, seatId, cookie: response.headers.get("set-cookie").split(";")[0] };
  }
  const host = await register("/api/rooms", { name: "彩排1", ...body });
  const members = [host];
  for (let index = 1; index < count; index++) {
    members.push(await register("/api/rooms/" + host.roomCode + "/join", { name: "彩排" + (index + 1), invite: host.invite }));
  }
  return { origin, roomCode: host.roomCode, gameId: host.gameId, members };
}

export async function openTestPeer(table, member, pendingIds = [], onFrame) {
  const address = new URL("/api/rooms/" + table.roomCode + "/ws", table.origin);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  if (!member) address.searchParams.set("view", "public");
  const began = performance.now();
  const socket = new WebSocket(address, { headers: { Origin: table.origin, ...(member && { Cookie: member.cookie }) } });
  const events = new EventEmitter();
  const state = { view: null, sync: null, syncMs: null };
  let failure;
  function wait(event, predicate = () => true, timeout = 20_000) {
    return new Promise((resolve, reject) => {
      if (failure) { reject(failure); return; }
      const timeoutId = setTimeout(() => fail(Error("Timed out waiting for " + event)), timeout);
      function clear() { clearTimeout(timeoutId); events.off("failure", fail); events.off(event, listener); }
      function fail(reason) { clear(); reject(reason); }
      function listener(value) { if (predicate(value)) { clear(); resolve(value); } }
      events.on(event, listener);
      events.once("failure", fail);
    });
  }
  function failed(reason) { failure = reason; events.emit("failure", reason); }
  socket.onopen = () => socket.send(JSON.stringify({
    type: "hello", tabId: member ? "seat-" + member.seatId : "screen", gameId: table.gameId, pendingIds,
  }));
  socket.onerror = () => failed(Error("WebSocket connection failed"));
  socket.onclose = ({ code }) => failed(Error("WebSocket closed (" + code + ")"));
  socket.onmessage = ({ data }) => {
    const at = performance.now();
    const message = JSON.parse(data);
    if (message.type === "error" || message.type === "retry") { failed(Error(message.message ?? "Room requested a retry")); return; }
    if (message.view) {
      state.view = message.view;
      if (onFrame) onFrame(Buffer.byteLength(data));
      socket.send(JSON.stringify({ type: "seen", version: message.view.version }));
      events.emit("view", message.view);
    }
    if (message.type === "sync") {
      state.sync = message;
      state.syncMs = at - began;
      events.emit("sync", message);
    }
    if (message.type === "receipt") events.emit(message.receipt.id, { receipt: message.receipt, at });
  };
  try {
    await wait("sync");
    assert.equal(state.view.gameId, table.gameId);
    assert.equal(state.view.viewer, member ? "player" : "public");
    if (member) { assert.equal(state.view.you.seatId, member.seatId); assert.equal(state.sync.control.write, true); }
    else assert.equal("you" in state.view, false);
  } catch (error) { socket.close(); throw error; }
  return {
    get view() { return state.view; }, sync: state.sync, syncMs: state.syncMs,
    close() { socket.close(); },
    async version(min) { if (state.view.version < min) await wait("view", (view) => view.version >= min); return state.view; },
    async submit(action, original) {
      const msg = original ?? { type: "command", id: randomUUID(), gameId: table.gameId, phaseId: state.view.phaseId, action };
      const start = performance.now();
      const completion = wait(msg.id);
      socket.send(JSON.stringify(msg));
      const { receipt, at } = await completion;
      return { receipt, msg, ms: at - start };
    },
  };
}

export function openTablePeers(table, pendingIds = [], onFrame) {
  return Promise.all([...table.members, null].map((member, i) => openTestPeer(table, member, i === 0 ? pendingIds : [], onFrame)));
}
export function synchronized(peers, version) { return Promise.all(peers.map(peer => peer.version(version))); }

export function openingAction(view, map) {
  if (view.phase === "lobby") return { type: "start" };
  const spot = map.checks.openingExample[view.setupStep];
  if (view.phase === "setup-settlement") return { type: "place-settlement", vertexId: spot.vertexId };
  if (view.phase === "setup-road") return { type: "place-road", edgeId: spot.roadEdgeId };
  return null;
}
