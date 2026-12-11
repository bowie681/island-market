import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { ClientMessage, Command, JoinedSession, ServerMessage } from "../src/shared/protocol";

const ROOMS = "/api/rooms";

async function post(origin: string, path: string, body: object, cookie?: string) {
  return fetch(origin + path, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

async function createdRoom(origin: string) {
  const response = await post(origin, ROOMS, { name: "房主", mapId: "first-harvest-19" });
  expect(response.status).toBe(201);
  const session = await response.json() as JoinedSession;
  const header = response.headers.get("Set-Cookie")!;
  expect(header.includes("HttpOnly")).toBe(true);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return { path: `${ROOMS}/${session.roomCode}`, session, cookie: header.split(";")[0] };
}

class Peer {
  private readonly socket: WebSocket;
  readonly messages: ServerMessage[] = [];
  closeCode: number | null = null;

  constructor(
    origin: string,
    path: string,
    cookie: string,
    hello: Extract<ClientMessage, { type: "hello" }>,
    { publicView = false, acknowledge = true, dropReceipts = false } = {},
  ) {
    const url = new URL(`${path}/ws`, origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (publicView) url.searchParams.set("view", "public");
    this.socket = new WebSocket(url, { headers: { Origin: origin, Cookie: cookie } });
    this.socket.addEventListener("open", () => this.send(hello));
    this.socket.addEventListener("close", ({ code }) => { this.closeCode = code; });
    this.socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data as string) as ServerMessage;
      if (dropReceipts && message.type === "receipt") return;
      this.messages.push(message);
      if (acknowledge && (message.type === "sync" || message.type === "snapshot")) {
        this.send({ type: "seen", version: message.view.version });
      }
    });
  }

  send(message: ClientMessage) {
    this.socket.send(JSON.stringify(message));
  }

  close() {
    if (this.socket.readyState < WebSocket.CLOSING) this.socket.close();
  }

  async next<T extends ServerMessage["type"]>(type: T, from = 0) {
    const message = () => this.messages.slice(from).find((item) => item.type === type);
    await expect.poll(message).toBeDefined();
    return message() as Extract<ServerMessage, { type: T }>;
  }
}

test("SQLite receipts survive lost delivery and tabs cannot reuse stale control", async ({ baseURL }) => {
  const origin = baseURL!;
  const { path, session, cookie } = await createdRoom(origin);
  for (const name of ["青帆", "钟楼", "南湾"]) {
    const response = await post(origin, path + "/join", { name, invite: session.invite });
    expect(response.status).toBe(201);
    expect("invite" in await response.json()).toBe(false);
  }

  const peers: Peer[] = [];
  const attach = (tabId: string, options?: ConstructorParameters<typeof Peer>[4], pendingIds: string[] = []) => {
    const peer = new Peer(origin, path, cookie,
      { type: "hello", gameId: session.gameId, tabId, pendingIds }, options);
    peers.push(peer);
    return peer;
  };

  try {
    const host = attach("first-tab", { dropReceipts: true });
    const screen = attach("screen", { publicView: true, acknowledge: false });
    const [first, observed] = await Promise.all([host.next("sync"), screen.next("sync")]);
    expect(first.control.write).toBe(true);
    expect(observed.control.write).toBe(false);
    expect(observed.view.viewer).toBe("public");
    expect(observed.view).not.toHaveProperty("you");
    expect(observed.view).not.toHaveProperty("deck");

    const start: Command = {
      type: "command", id: randomUUID(), gameId: session.gameId, phaseId: first.view.phaseId, action: { type: "start" },
    };
    host.send(start);
    const committed = await host.next("snapshot");
    expect(committed.view.phase).toBe("setup-settlement");
    expect(screen.messages.some(({ type }) => type === "snapshot")).toBe(false);
    screen.send({ type: "seen", version: observed.view.version });
    expect((await screen.next("snapshot")).view.version).toBe(committed.view.version);

    host.close();
    const sameTab = attach("first-tab", {}, [start.id]);
    const resumed = await sameTab.next("sync");
    expect(resumed.view.version).toBe(first.view.version + 1);
    const receipt = { id: start.id, version: committed.view.version, ok: true };
    expect(resumed.receipts).toEqual([receipt]);

    sameTab.send(start);
    expect((await sameTab.next("receipt")).receipt).toEqual(receipt);
    const since = sameTab.messages.length;
    sameTab.send({ ...start, action: { type: "pause" } });
    expect((await sameTab.next("receipt", since)).receipt).toMatchObject({ ok: false, error: "command-conflict" });

    const secondTab = attach("second-tab");
    expect((await secondTab.next("sync")).control.write).toBe(true);
    expect((await sameTab.next("control")).control.write).toBe(false);
    const afterTakeover = sameTab.messages.length;
    sameTab.send(start);
    expect((await sameTab.next("receipt", afterTakeover)).receipt).toMatchObject({ ok: false, error: "no-control" });
    expect((await attach("first-tab").next("sync")).control.write).toBe(false);
  } finally {
    peers.forEach((peer) => peer.close());
  }
});

test("one-time seat transfer revokes the prior socket and browser session", async ({ baseURL }) => {
  const origin = baseURL!;
  const { path, session, cookie } = await createdRoom(origin);
  const old = new Peer(origin, path, cookie, { type: "hello", tabId: "old-device", pendingIds: [] });
  let replacement: Peer | undefined;
  try {
    expect((await old.next("sync")).control.write).toBe(true);
    const response = await post(origin, path + "/recover", { recoveryKey: session.recoveryKey });
    expect(response.status).toBe(200);
    const recovered = await response.json() as JoinedSession;
    expect(recovered.seatId).toBe(session.seatId);
    expect(recovered.gameId).toBe(session.gameId);
    expect(recovered.recoveryKey === session.recoveryKey).toBe(false);
    await expect.poll(() => old.closeCode).toBe(4003);
    expect((await post(origin, path + "/recover", { recoveryKey: session.recoveryKey })).status).toBe(403);

    const expired = await fetch(origin + path + "/session", { headers: { Cookie: cookie } });
    expect(await expired.json()).toEqual({ kind: "guest", roomCode: session.roomCode });

    replacement = new Peer(origin, path, response.headers.get("Set-Cookie")!.split(";")[0],
      { type: "hello", tabId: "new-device", pendingIds: [] });
    const restored = await replacement.next("sync");
    expect(restored.control.write).toBe(true);
    expect(restored.view).toMatchObject({ viewer: "player", you: { seatId: session.seatId } });
  } finally {
    old.close();
    replacement?.close();
  }
});
