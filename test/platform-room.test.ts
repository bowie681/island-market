import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { BuildOptions, BuildResult } from "esbuild";
import type { Miniflare } from "miniflare";
import type { Snapshot } from "../src/game/rules";
import { mapsForSeats } from "../src/shared/maps";
import type { NumberCoveView } from "../src/shared/numberCove";
import type { ClientMessage, JoinedSession, PlatformAction, PlatformCommand, PlatformView, Receipt, ServerMessage } from "../src/shared/protocol";

const require = createRequire(import.meta.url);
const fromWrangler = createRequire(require.resolve("wrangler/package.json"));
const { build } = fromWrangler("esbuild") as { build(options: BuildOptions): Promise<BuildResult> };
const { Miniflare: createRuntime } = fromWrangler("miniflare") as { Miniflare: typeof Miniflare };
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = "board-game-protocol-test";
const ROOM_CLASS = "RoomUnderTest";
const RETENTION = 7 * 24 * 60 * 60 * 1000;
let runtime: Miniflare;
let origin: string;

interface RoomTestStorage {
  readAlarm(): Promise<number | null>;
  armAlarm(time: number): Promise<void>;
  query<Row extends Record<string, unknown>>(sql: string, ...bindings: (string | number)[]): Promise<Row[]>;
}

before(async () => {
  const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  const { outputFiles } = await build({
    stdin: { resolveDir: ROOT, contents: `
      import worker, { IslandRoom } from './src/worker/index.ts';
      export default worker;
      export class ${ROOM_CLASS} extends IslandRoom {
        readAlarm() { return this.ctx.storage.getAlarm(); }
        armAlarm(time) { return this.ctx.storage.setAlarm(time); }
        query(sql, ...bindings) { return this.ctx.storage.sql.exec(sql, ...bindings).toArray(); }
      }
    ` },
    bundle: true, format: "esm", external: ["cloudflare:workers"], write: false,
  });
  runtime = new createRuntime({
    host: "127.0.0.1", port: 0, logRequests: false,
    workers: [{ config: {
      name: SCRIPT, compatibilityDate: config.compatibility_date,
      manifest: { mainModule: "test.mjs", modules: { "test.mjs": { type: "esm", contents: outputFiles![0].text } } },
      env: { ROOMS: { type: "durable-object", worker: SCRIPT, exportName: ROOM_CLASS } },
      exports: { [ROOM_CLASS]: { type: "durable-object", storage: "sqlite" } },
    } }],
  });
  origin = (await runtime.ready).origin;
});

after(async () => { await runtime?.dispose(); });

async function until<T>(read: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  const deadline = performance.now() + 7_000;
  while (performance.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await delay(8);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function storage(roomCode: string) {
  const rooms = await runtime.getDurableObjectNamespace("ROOMS");
  return rooms.getByName(roomCode) as unknown as RoomTestStorage;
}

function path(code: string, operation: string) { return `/api/rooms/${code}/${operation}`; }

function post(pathname: string, body: object, cookie?: string) {
  return fetch(origin + pathname, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

type Seated = JoinedSession & { cookie: string };

async function joined(response: Response, status = 201): Promise<Seated> {
  assert.equal(response.status, status, await response.clone().text());
  const header = response.headers.get("Set-Cookie");
  assert(header?.includes("HttpOnly"));
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  return { ...await response.json() as JoinedSession, cookie: header.split(";")[0] };
}

type Hello = Extract<ClientMessage, { type: "hello" }>;
type Sync = Extract<ServerMessage, { type: "sync" }>;
type ReceiptFrame = Extract<ServerMessage, { type: "receipt" }>;

class Peer {
  readonly frames: ServerMessage[] = [];
  view: PlatformView | undefined;
  closeCode: number | undefined;
  private readonly socket: WebSocket;

  constructor(roomCode: string, hello: Omit<Hello, "type">, cookie?: string,
    { publicView = !cookie, autoSeen = true, discardReceipts = false } = {}) {
    const url = new URL(path(roomCode, "ws"), origin);
    url.protocol = "ws:";
    if (publicView) url.searchParams.set("view", "public");
    this.socket = new WebSocket(url, { headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
    this.socket.addEventListener("open", () => this.send({ type: "hello", ...hello }));
    this.socket.addEventListener("close", ({ code }) => { this.closeCode = code; });
    this.socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data as string) as ServerMessage;
      if (message.type === "receipt" && discardReceipts) return;
      this.frames.push(message);
      if (message.type === "sync" || message.type === "snapshot") {
        this.view = message.view;
        if (autoSeen) this.send({ type: "seen", version: message.view.version });
      }
    });
  }

  send(message: ClientMessage) { this.socket.send(JSON.stringify(message)); }
  close() { if (this.socket.readyState < WebSocket.CLOSING) this.socket.close(); }
  sync(): Promise<Sync> {
    return until(() => this.frames.find((frame): frame is Sync => frame.type === "sync"), "initial WebSocket view");
  }
  at(version: number): Promise<PlatformView> {
    return until(() => this.view && this.view.version >= version ? this.view : undefined, `view at version ${version}`);
  }
  async command(command: PlatformCommand): Promise<Receipt> {
    const from = this.frames.length;
    this.send(command);
    return until(() => this.frames.slice(from).find((frame): frame is ReceiptFrame =>
      frame.type === "receipt" && frame.receipt.id === command.id)?.receipt, `receipt for ${command.action.type}`);
  }
}

function action(view: PlatformView, input: PlatformAction): PlatformCommand {
  return { type: "command", id: randomUUID(), gameId: view.gameId, phaseId: view.phaseId, action: input };
}

function cove(view: PlatformView): NumberCoveView {
  assert.equal(view.gameKind, "number-cove");
  return view;
}

test("8 real seats play three guessing rounds through recovery, hibernation, and a slow public screen", { timeout: 40_000 }, async () => {
  const host = await joined(await post("/api/rooms", { name: "房主", gameKind: "number-cove", seatCount: 8 }));
  assert.equal(host.gameKind, "number-cove");
  const members = [host];
  for (let index = 1; index < 8; index++) {
    const member = await joined(await post(path(host.roomCode, "join"), { name: `玩家 ${index}`, invite: host.invite }));
    assert.equal(member.seatId, index);
    assert.equal(member.invite, undefined);
    members.push(member);
  }
  assert.equal((await post(path(host.roomCode, "join"), { name: "溢出", invite: host.invite })).status, 409);

  const sockets: Peer[] = [];
  function attach(tabId: string, cookie?: string, pendingIds: string[] = [], options?: ConstructorParameters<typeof Peer>[3]) {
    const peer = new Peer(host.roomCode, { gameId: host.gameId, tabId, pendingIds }, cookie, options);
    sockets.push(peer);
    return peer;
  }
  const players = members.map((member) => attach(`seat-${member.seatId}`, member.cookie, [], { discardReceipts: member.seatId === 1 }));
  const publicScreen = attach("screen", host.cookie, [], { publicView: true });
  const slowScreen = attach("slow-screen", undefined, [], { autoSeen: false });
  try {
    const [initial, slow] = await Promise.all([publicScreen.sync(), slowScreen.sync(), ...players.map((player) => player.sync())]);
    assert.equal(initial.view.viewer, "public");
    const started = await players[0].command(action(initial.view, { type: "start" }));
    assert.equal(started.ok, true);
    const collecting = await publicScreen.at(started.version);
    assert.equal(collecting.phase, "collecting");
    const deniedPublic = await publicScreen.command(action(collecting, { type: "submit-number", value: 3 }));
    assert.deepEqual(deniedPublic, { id: deniedPublic.id, version: started.version, ok: false, error: "not-allowed" });

    const sealed = action(collecting, { type: "submit-number", value: 4 });
    players[1].send(sealed);
    const publicView = cove(await publicScreen.at(started.version + 1));
    const own = cove(await players[1].at(publicView.version));
    const hostView = cove(await players[0].at(publicView.version));
    assert(!("you" in publicView));
    assert(!("submissions" in publicView));
    assert.deepEqual(publicView.rounds, []);
    assert.equal(publicView.seats[1].submitted, true);
    assert(own.viewer === "player" && hostView.viewer === "player");
    assert.equal(own.you.submittedNumber, 4);
    assert.equal(hostView.you.submittedNumber, null);
    const { serverNow: _, viewer: _role, you: _private, ...shared } = hostView;
    const { serverNow: _time, viewer: _public, ...screen } = publicView;
    assert.deepEqual(shared, screen);
    assert.equal(slowScreen.view?.version, slow.view.version);

    await runtime.unsafeEvictDurableObject(SCRIPT, ROOM_CLASS, { name: host.roomCode, webSockets: "hibernate" });
    slowScreen.send({ type: "seen", version: slow.view.version });
    const caughtUp = cove(await slowScreen.at(publicView.version));
    assert.equal(caughtUp.phase, "collecting");
    assert.equal(caughtUp.seats[1].submitted, true);
    assert(!("you" in caughtUp));

    const store = await storage(host.roomCode);
    assert.equal(await store.readAlarm(), null);
    await store.query("CREATE TRIGGER reject_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'test storage failure'); END");
    players[0].send(action(publicView, { type: "submit-number", value: 0 }));
    await until(() => players[0].frames.some(({ type }) => type === "retry") ? true : undefined, "failed transaction");
    const afterFailure = await attach("public-after-failure").sync();
    assert.equal(afterFailure.view.version, publicView.version);
    assert.equal(cove(afterFailure.view).seats[0].submitted, false);
    assert.equal(publicScreen.view?.version, publicView.version);
    assert.deepEqual(await store.query("SELECT version FROM room"), [{ version: publicView.version }]);
    await store.query("DROP TRIGGER reject_receipt");

    players[1].close();
    players[1] = attach("seat-1", members[1].cookie, [sealed.id]);
    const restored = await players[1].sync();
    const committed = { id: sealed.id, version: publicView.version, ok: true };
    assert.deepEqual(restored.receipts, [committed]);
    assert.deepEqual(await players[1].command(sealed), committed);
    const another = await attach("other-host-tab", host.cookie, [sealed.id]).sync();
    assert.deepEqual(another.receipts, []);
    players[0] = attach("replacement-host-tab", host.cookie);
    await players[0].sync();
    const conflicting = await players[1].command({ ...sealed, action: { type: "submit-number", value: 1 } });
    assert(conflicting.ok === false && conflicting.error === "command-conflict");

    const values = [[0, 4, 6, 10, 0, 0, 10, 10], [5, 0, 10, 5, 0, 0, 10, 10], [8, 4, 6, 2, 0, 0, 10, 10]];
    const closest = [[1, 2], [0, 3], [1, 2]];
    const lastPlayedAt = Date.now();
    for (const [round, picks] of values.entries()) {
      const current = publicScreen.view!;
      const submissions = picks.flatMap((value, seat) => round === 0 && seat === 1 ? [] : [
        players[seat].command(action(current, { type: "submit-number", value })),
      ]);
      const receipts = await Promise.all(submissions);
      assert(receipts.every(({ ok }) => ok));
      const revealed = cove(await publicScreen.at(Math.max(...receipts.map(({ version }) => version))));
      assert.equal(revealed.rounds.length, round + 1);
      assert.equal(revealed.rounds[round].average, 5);
      assert.deepEqual(revealed.rounds[round].picks.map(({ value }) => value), picks);
      assert.deepEqual(revealed.rounds[round].closestSeatIds, closest[round]);
    }
    const final = cove(publicScreen.view!);
    assert.equal(final.phase, "finished");
    assert.deepEqual(final.winnerSeatIds, [1, 2]);
    assert.deepEqual(final.seats.map(({ score }) => score), [1, 2, 2, 1, 0, 0, 0, 0]);
    assert.deepEqual(await players[1].command(sealed), committed);
    assert.equal(publicScreen.view?.version, final.version);

    const entries = await store.query<{ version: number; at: number; seat_id: number; kind: string }>("SELECT * FROM events ORDER BY version");
    assert.equal(entries.filter(({ kind }) => kind === "submit-number").length, 24);
    assert.deepEqual(Object.keys(entries.at(-1)!).sort(), ["at", "kind", "seat_id", "version"]);
    const purgeAt = entries.at(-1)!.at + RETENTION;
    assert(purgeAt >= lastPlayedAt + RETENTION);
    assert.equal(await store.readAlarm(), purgeAt);
    assert.deepEqual(await store.query("SELECT purge_at FROM room_retention"), [{ purge_at: purgeAt }]);

    await store.armAlarm(Date.now() - 1);
    await until(async () => await store.readAlarm() === purgeAt ? true : undefined, "early alarm rescheduled");
    assert.equal((await fetch(origin + path(host.roomCode, "session"))).status, 200);

    await store.query("UPDATE room_retention SET purge_at = ?", Date.now() - 1);
    await store.armAlarm(Date.now() - 1);
    await until(() => publicScreen.closeCode === 4004 ? true : undefined, "expired room to close sockets");
    assert.equal((await fetch(origin + path(host.roomCode, "session"))).status, 404);
    for (const name of ["room", "members", "member_tabs", "receipts", "events", "room_retention"]) {
      assert.deepEqual(await store.query(`SELECT COUNT(*) AS total FROM ${name}`), [{ total: 0 }]);
    }
  } finally {
    sockets.forEach((peer) => peer.close());
  }
});

test("concurrent market replies survive reconnect and a retried confirmation settles once", { timeout: 30_000 }, async () => {
  const host = await joined(await post("/api/rooms", { name: "房主", mapId: mapsForSeats(4)[0].id }));
  const members = [host];
  for (let i = 1; i < 4; i++) {
    members.push(await joined(await post(path(host.roomCode, "join"), { name: `玩家 ${i}`, invite: host.invite })));
  }
  const store = await storage(host.roomCode);
  const [row] = await store.query<{ snapshot: string }>("SELECT snapshot FROM room");
  const saved: Snapshot = JSON.parse(row.snapshot);
  Object.assign(saved, { actor: 0, primarySeatId: 0, turn: 1, phase: "action" });
  saved.seats[0].hand.wood = saved.seats[1].hand.brick = saved.seats[2].hand.brick = 1;
  saved.bank.wood -= 1;
  saved.bank.brick -= 2;
  await store.query("UPDATE room SET snapshot = ?", JSON.stringify(saved));

  function attach(member: Seated, pendingIds: string[] = []) {
    return new Peer(host.roomCode, { gameId: host.gameId, tabId: `market-${member.seatId}`, pendingIds }, member.cookie);
  }
  const players = members.map(member => attach(member));
  try {
    const [maker] = await Promise.all(players.map(player => player.sync()));
    const offered = await players[0].command(action(maker.view, { type: "offer-trade", give: { wood: 1 }, want: { brick: 1 } }));
    assert(offered.ok);
    const view = await players[1].at(offered.version);
    assert(view.gameKind === "island" && view.viewer === "player" && view.you.marketOffer);
    const { id: offerId, revision } = view.you.marketOffer;
    const replies = await Promise.all([1, 2].map(i => players[i].command(action(view, { type: "respond-trade", offerId, revision, response: "accept" }))));
    assert(replies.every(reply => reply.ok));
    const version = Math.max(...replies.map(reply => reply.version));
    const waiting = await players[0].at(version);
    assert(waiting.gameKind === "island" && waiting.viewer === "player");
    assert.deepEqual(waiting.you.marketOffer?.responses, { 1: "accept", 2: "accept" });
    assert.equal(waiting.you.hand.wood, 1);

    players[0].close();
    players[0] = attach(host);
    const resumed = await players[0].sync();
    assert(resumed.view.gameKind === "island" && resumed.view.viewer === "player");
    assert.deepEqual(resumed.view.you.marketOffer, waiting.you.marketOffer);
    const confirm = action(waiting, { type: "confirm-trade", offerId, revision, partnerSeatId: 2 });
    players[0].send(confirm);
    await players[2].at(version + 1);
    players[0].close();
    players[0] = attach(host, [confirm.id]);
    const restored = await players[0].sync();
    assert.deepEqual(restored.receipts, [{ id: confirm.id, ok: true, version: version + 1 }]);
    assert.deepEqual(await players[0].command(confirm), restored.receipts[0]);
    const other = await players[0].command(action(waiting, { type: "confirm-trade", offerId, revision, partnerSeatId: 1 }));
    assert(!other.ok && other.error === "trade-unavailable");
    const [result] = await store.query<{ snapshot: string }>("SELECT snapshot FROM room");
    const final: Snapshot = JSON.parse(result.snapshot);
    assert.deepEqual(final.seats.map(({ hand }) => [hand.wood, hand.brick]), [[0, 1], [0, 1], [1, 0], [0, 0]]);
    assert.equal(final.marketOffer, undefined);
  } finally {
    players.forEach(player => player.close());
  }
});

test("old SQLite rows resume with the original seat cookie, private hand, and committed receipt", { timeout: 30_000 }, async () => {
  // Produced once by the frozen four-seat Worker rules after its first accepted roll.
  const fixture = JSON.parse(await readFile(new URL("./fixtures/island-v1.json", import.meta.url), "utf8"));
  const code = "ABCD2345";
  const token = "ab".repeat(32);
  const cookie = `island-seat-${code}=${token}`;
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  const store = await storage(code);
  await store.query("INSERT INTO room (singleton, version, snapshot, invite) VALUES (1, ?, ?, ?)",
    fixture.snapshot.version, JSON.stringify(fixture.snapshot), "12".repeat(16));
  await store.query("INSERT INTO members (seat_id, session_hash, recovery_hash) VALUES (0, ?, ?)", digest(token), digest("old-recovery"));
  await store.query("INSERT INTO receipts (game_id, seat_id, command_id, fingerprint, receipt) VALUES (?, 0, ?, ?, ?)",
    fixture.snapshot.gameId, fixture.command.id, JSON.stringify(fixture.command), JSON.stringify(fixture.receipt));

  const readSession = () => fetch(origin + path(code, "session"), { headers: { Cookie: cookie } });
  const session = await readSession();
  assert.equal(session.status, 200);
  const meta = await session.json();
  assert.deepEqual({ id: meta.gameId, seat: meta.seatId, game: meta.gameKind }, { id: fixture.snapshot.gameId, seat: 0, game: "island" });
  const hello = { tabId: "legacy-tab", gameId: fixture.snapshot.gameId, pendingIds: [fixture.command.id] };
  const oldPlayer = new Peer(code, hello, cookie);
  const oldScreen = new Peer(code, { tabId: "legacy-screen", pendingIds: [] });
  let unknownVersion: Peer | undefined;
  try {
    const [player, screen] = await Promise.all([oldPlayer.sync(), oldScreen.sync()]);
    assert.equal(player.view.protocolVersion, 1);
    assert(player.view.gameKind === "island" && player.view.viewer === "player");
    assert.equal(player.view.seatCount, 4);
    assert.equal(player.view.rulesId, "base_4");
    assert.equal(player.view.version, fixture.snapshot.version);
    assert.equal(player.view.phaseId, fixture.snapshot.phaseId);
    assert.deepEqual(player.view.roll, fixture.snapshot.roll);
    assert.deepEqual(player.view.you.hand, fixture.snapshot.seats[0].hand);
    assert.deepEqual(player.view.roads, fixture.snapshot.roads);
    assert.deepEqual(player.receipts, [fixture.receipt]);
    assert.deepEqual(await oldPlayer.command(fixture.command), fixture.receipt);
    assert(!("you" in screen.view) && !("deck" in screen.view));

    const ended = await oldPlayer.command(action(player.view, { type: "end-turn" }));
    assert.equal(ended.ok, true);
    assert.equal(ended.version, fixture.snapshot.version + 1);
    const next = await oldScreen.at(ended.version);
    assert(next.gameKind === "island" && next.actor === 1 && next.phase === "roll");
    const [saved] = await store.query<{ snapshot: string }>("SELECT snapshot FROM room");
    const persisted = JSON.parse(saved.snapshot);
    assert.equal(persisted.schemaVersion, 2);
    assert.equal(persisted.rulesVersion, fixture.snapshot.rulesVersion);
    assert.deepEqual(persisted.deck, fixture.snapshot.deck);
    assert.deepEqual(await store.query("SELECT * FROM room_retention"), []);

    await store.query("UPDATE room SET snapshot = ?", JSON.stringify({ ...persisted, rulesVersion: 2 }));
    const unsupported = await readSession();
    assert.equal(unsupported.status, 409);
    assert.match((await unsupported.json()).error, /规则或存档版本/);
    unknownVersion = new Peer(code, { tabId: "unknown-version", pendingIds: [] }, cookie);
    await until(() => unknownVersion?.closeCode === 4005 ? true : undefined, "unknown snapshot to be rejected");
    assert.deepEqual(unknownVersion.frames.map(({ type }) => type), ["error"]);
  } finally {
    oldPlayer.close();
    oldScreen.close();
    unknownVersion?.close();
  }
});

test("map and seat selection is validated before creation and an open room survives an alarm", { timeout: 25_000 }, async () => {
  const fourMap = mapsForSeats(4)[0].id;
  const eightMap = mapsForSeats(8)[0].id;
  for (const setup of [
    { mapId: eightMap },
    { gameKind: "island", mapId: fourMap, seatCount: 8 },
    { gameKind: "undefined", mapId: fourMap },
    { gameKind: "number-cove" },
    { gameKind: "number-cove", seatCount: 9 },
  ]) {
    assert.equal((await post("/api/rooms", { name: "选择地图", ...setup })).status, 400);
  }
  const legacyClient = await joined(await post("/api/rooms", { name: "旧客户端", mapId: fourMap }));
  const expanded = await joined(await post("/api/rooms", { name: "八席", mapId: eightMap, seatCount: 8 }));
  const peers = [legacyClient, expanded].map(({ roomCode }) => new Peer(roomCode, { tabId: "screen", pendingIds: [] }));
  try {
    const [base, house] = await Promise.all(peers.map((peer) => peer.sync()));
    assert.deepEqual([base.view, house.view].map((view) => view.gameKind === "island" && view.seatCount), [4, 8]);
    const store = await storage(expanded.roomCode);
    await store.query("UPDATE room_retention SET purge_at = ?", Date.now() - 1);
    await store.armAlarm(Date.now() - 1);
    await until(async () => await store.readAlarm() === null ? true : undefined, "open-room alarm to run");
    assert.equal((await fetch(origin + path(expanded.roomCode, "session"))).status, 200);
    assert.equal(peers[1].closeCode, undefined);
  } finally {
    peers.forEach((peer) => peer.close());
  }
});
