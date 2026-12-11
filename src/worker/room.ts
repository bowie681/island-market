import { isPractice, nextComputerSeat, playComputer } from "../game/practice";
import { DurableObject } from "cloudflare:workers";
import type { ActiveGame, GameSnapshot, RoomSetup } from "../platform/contracts";
import { createGame, isUnsupportedSnapshot, restoreGame } from "../platform/games";
import type { SeatId } from "../shared/model";
import { clientMessageSchema, UNSUPPORTED_ROOM_MESSAGE } from "../shared/protocol";
import type { ClientMessage, Control, PlatformCommand, Receipt, SeatSession, ServerMessage } from "../shared/protocol";
import { ruleInput } from "./security";

export interface Env {
  ROOMS: DurableObjectNamespace<IslandRoom>;
  ASSETS: Fetcher;
}

type Hashes = { sessionHash: string; recoveryHash: string };
type Member = {
  seat_id: SeatId;
  session_hash: string;
  generation: number;
  controller_tab: string | null;
};
type DatabaseRoom = { snapshot: string; invite: string };
type SavedRoom = { game: ActiveGame; invite: string };
type PrivateSession = Omit<SeatSession, "kind" | "roomCode">;
type SocketIdentity = { seatId: SeatId; sessionHash: string } | null;
type SocketAttachment = {
  identity: SocketIdentity;
  tabId: string | null;
  control: Control;
  sentVersion: number | null;
  seenVersion: number | null;
};

const FINISHED_ROOM_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export class IslandRoom extends DurableObject<Env> {
  private latestGame: ActiveGame | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS room (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        version INTEGER NOT NULL,
        snapshot TEXT NOT NULL,
        invite TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS members (
        seat_id INTEGER PRIMARY KEY,
        session_hash TEXT UNIQUE NOT NULL,
        recovery_hash TEXT UNIQUE NOT NULL,
        generation INTEGER NOT NULL DEFAULT 0,
        controller_tab TEXT
      );
      CREATE TABLE IF NOT EXISTS member_tabs (
        seat_id INTEGER NOT NULL,
        tab_id TEXT NOT NULL,
        PRIMARY KEY (seat_id, tab_id)
      );
      CREATE TABLE IF NOT EXISTS receipts (
        game_id TEXT NOT NULL,
        seat_id INTEGER NOT NULL,
        command_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        receipt TEXT NOT NULL,
        PRIMARY KEY (game_id, seat_id, command_id)
      );
      CREATE TABLE IF NOT EXISTS events (
        version INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        seat_id INTEGER NOT NULL,
        kind TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS computer_turn (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        version INTEGER NOT NULL,
        due_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_retention (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        purge_at INTEGER
      );
    `);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private get sql() {
    return this.ctx.storage.sql;
  }

  private readRoom(): SavedRoom | null {
    const row = this.sql.exec<DatabaseRoom>("SELECT snapshot, invite FROM room WHERE singleton = 1").toArray()[0];
    return row ? { game: restoreGame(JSON.parse(row.snapshot)), invite: row.invite } : null;
  }

  private roomExists(): boolean {
    return this.sql.exec("SELECT singleton FROM room WHERE singleton = 1").toArray().length > 0;
  }

  private rememberGame(game: ActiveGame): ActiveGame {
    const latest = this.latestGame;
    if (latest?.snapshot.gameId === game.snapshot.gameId && latest.snapshot.version >= game.snapshot.version) return latest;
    this.latestGame = game;
    return game;
  }

  private readMember(sessionHash: string | null): Member | null {
    if (!sessionHash) return null;
    return this.sql.exec<Member>(
      "SELECT seat_id, session_hash, generation, controller_tab FROM members WHERE session_hash = ?",
      sessionHash,
    ).toArray()[0] ?? null;
  }

  private seatSession(room: SavedRoom, seatId: SeatId): PrivateSession {
    return {
      gameId: room.game.snapshot.gameId,
      gameKind: room.game.snapshot.gameKind,
      seatId,
      host: seatId === 0,
      ...(seatId === 0 && !room.game.snapshot.practice ? { invite: room.invite } : {}),
    };
  }

  private addMember(seatId: SeatId, hashes: Hashes) {
    this.sql.exec(
      "INSERT INTO members (seat_id, session_hash, recovery_hash) VALUES (?, ?, ?)",
      seatId, hashes.sessionHash, hashes.recoveryHash,
    );
  }

  private writeVersion(state: GameSnapshot, seatId: SeatId, kind: string, at: number) {
    this.sql.exec("UPDATE room SET version = ?, snapshot = ? WHERE singleton = 1", state.version, JSON.stringify(state));
    this.sql.exec("INSERT INTO events (version, at, seat_id, kind) VALUES (?, ?, ?, ?)", state.version, at, seatId, kind);
  }

  createRoom(setup: RoomSetup, name: string, invite: string, credentials: Hashes): PrivateSession | null {
    return this.ctx.storage.transactionSync(() => {
      if (this.roomExists()) return null;
      const input = ruleInput();
      const game = createGame(setup, name, input);
      if (!game) return null;
      const state = game.snapshot;
      this.sql.exec(
        "INSERT INTO room (singleton, version, snapshot, invite) VALUES (1, ?, ?, ?)",
        state.version, JSON.stringify(state), invite,
      );
      this.addMember(0, credentials);
      this.sql.exec("INSERT INTO room_retention (singleton) VALUES (1)");
      this.sql.exec("INSERT INTO events (version, at, seat_id, kind) VALUES (?, ?, 0, 'create')", state.version, input.now);
      return this.seatSession({ game, invite }, 0);
    });
  }

  joinRoom(name: string, invite: string, previousSession: string | null, credentials: Hashes) {
    const result = this.ctx.storage.transactionSync(() => {
      const room = this.readRoom();
      if (!room) return { status: "missing" } as const;
      if (room.invite !== invite) return { status: "invalid-invite" } as const;

      const existing = this.readMember(previousSession);
      if (existing) {
        this.sql.exec("UPDATE members SET recovery_hash = ? WHERE seat_id = ?", credentials.recoveryHash, existing.seat_id);
        return { status: "existing", session: this.seatSession(room, existing.seat_id) } as const;
      }

      const joined = room.game.join(name);
      if (!joined) return { status: "unavailable" } as const;
      this.addMember(joined.seatId, credentials);
      this.writeVersion(joined.state.snapshot, joined.seatId, "join", Date.now());
      return {
        status: "joined",
        state: joined.state,
        session: this.seatSession({ game: joined.state, invite }, joined.seatId),
      } as const;
    });
    if (result.status === "joined") {
      this.broadcast(result.state);
      return { status: result.status, session: result.session } as const;
    }
    return result;
  }

  getSession(sessionHash: string | null) {
    const room = this.readRoom();
    if (!room) return null;
    const member = this.readMember(sessionHash);
    return { session: member ? this.seatSession(room, member.seat_id) : null, gameKind: room.game.snapshot.gameKind };
  }

  recoverSeat(recoveryHash: string, credentials: Hashes): PrivateSession | null {
    const session = this.ctx.storage.transactionSync(() => {
      const room = this.readRoom();
      if (!room) return null;
      const match = this.sql.exec<{ seat_id: SeatId }>(
        "SELECT seat_id FROM members WHERE recovery_hash = ?", recoveryHash,
      ).toArray()[0];
      if (!match) return null;

      this.sql.exec(`
        UPDATE members
        SET session_hash = ?, recovery_hash = ?, generation = generation + 1, controller_tab = NULL
        WHERE seat_id = ?
      `, credentials.sessionHash, credentials.recoveryHash, match.seat_id);
      this.sql.exec("DELETE FROM member_tabs WHERE seat_id = ?", match.seat_id);
      return this.seatSession(room, match.seat_id);
    });
    if (session) {
      for (const socket of this.ctx.getWebSockets(`seat:${session.seatId}`)) {
        this.closeSocket(socket, 4003, "Seat session changed");
      }
    }
    return session;
  }

  rotateRecoveryKey(sessionHash: string | null, recoveryHash: string): boolean {
    return this.ctx.storage.transactionSync(() => {
      const member = this.readMember(sessionHash);
      if (!member || !this.readRoom()) return false;
      this.sql.exec("UPDATE members SET recovery_hash = ? WHERE seat_id = ?", recoveryHash, member.seat_id);
      return true;
    });
  }

  fetch(request: Request): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ error: "此入口需要实时连接。" }, { status: 426, headers: { "Cache-Control": "no-store" } });
    }
    if (!this.roomExists()) {
      return Response.json({ error: "找不到这张桌。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const isPublic = request.headers.get("X-Island-View") === "public";
    const member = isPublic ? null : this.readMember(request.headers.get("X-Island-Session"));
    if (!isPublic && !member) {
      return Response.json({ error: "请先入座或恢复席位。" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [member ? `seat:${member.seat_id}` : "public"]);
    const attachment: SocketAttachment = {
      identity: member ? { seatId: member.seat_id, sessionHash: member.session_hash } : null,
      tabId: null,
      control: { write: false, generation: 0 },
      sentVersion: null,
      seenVersion: null,
    };
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== "string" || data.length > 12_000) {
      this.closeSocket(socket, 1009, "Invalid message size");
      return;
    }

    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      this.send(socket, { type: "error", message: "无法读取这条消息。" });
      return;
    }
    const parsed = clientMessageSchema.safeParse(value);
    if (!parsed.success) {
      this.send(socket, { type: "error", message: "无法读取这条消息。" });
      return;
    }
    const attachment = socket.deserializeAttachment() as SocketAttachment | null;
    if (!attachment) {
      this.closeSocket(socket, 1011, "Connection expired");
      return;
    }

    try {
      const message = parsed.data;
      if (message.type === "hello") {
        this.sync(socket, attachment, message);
      } else if (attachment.tabId === null) {
        this.send(socket, { type: "error", message: "请先同步对局。" });
      } else if (message.type === "seen") {
        this.acknowledge(socket, attachment, message.version);
      } else {
        await this.command(socket, attachment, message);
      }
    } catch (cause) {
      if (isUnsupportedSnapshot(cause)) {
        this.send(socket, { type: "error", message: UNSUPPORTED_ROOM_MESSAGE });
        this.closeSocket(socket, 4005, "Unsupported room version");
        return;
      }
      this.send(socket, { type: "retry" });
    }
  }

  webSocketClose(socket: WebSocket, code: number, reason: string) {
    if (code >= 1000 && ![1004, 1005, 1006, 1015].includes(code)) {
      this.closeSocket(socket, code, reason);
    }
  }

  webSocketError(socket: WebSocket) {
    this.closeSocket(socket, 1011, "Connection interrupted");
  }

  private sync(socket: WebSocket, attachment: SocketAttachment, message: Extract<ClientMessage, { type: "hello" }>) {
    const room = this.readRoom();
    if (!room) {
      this.closeSocket(socket, 4004, "Room unavailable");
      return;
    }
    const { game } = room;
    if (attachment.tabId !== null) {
      this.send(socket, { type: "error", message: "此连接已同步。" });
      return;
    }

    const identity = attachment.identity;
    let control: Control = { write: false, generation: 0 };
    let receipts: Receipt[] = [];
    if (identity) {
      const restored = this.ctx.storage.transactionSync(() => {
        const member = this.readMember(identity.sessionHash);
        if (!member || member.seat_id !== identity.seatId) return null;
        const knownTab = this.sql.exec<{ tab_id: string }>(
          "SELECT tab_id FROM member_tabs WHERE seat_id = ? AND tab_id = ?", identity.seatId, message.tabId,
        ).toArray()[0];

        const write = Boolean(message.takeControl || !knownTab || member.controller_tab === message.tabId);
        const generation = member.generation + (write ? 1 : 0);
        if (write) {
          this.sql.exec("INSERT OR IGNORE INTO member_tabs (seat_id, tab_id) VALUES (?, ?)", identity.seatId, message.tabId);
          this.sql.exec(
            "UPDATE members SET generation = ?, controller_tab = ? WHERE seat_id = ?",
            generation, message.tabId, identity.seatId,
          );
        }

        const gameId = game.snapshot.gameId;
        const receipts = message.gameId === gameId
          ? [...new Set(message.pendingIds)].flatMap((id) => {
              const found = this.receipt(gameId, identity.seatId, id);
              return found ? [JSON.parse(found.receipt) as Receipt] : [];
            })
          : [];
        return { control: { write, generation }, receipts };
      });

      if (!restored) {
        this.closeSocket(socket, 4003, "Seat session changed");
        return;
      }
      ({ control, receipts } = restored);
    }

    attachment.tabId = message.tabId;
    attachment.control = control;
    attachment.sentVersion = game.snapshot.version;
    socket.serializeAttachment(attachment);
    this.rememberGame(game);
    this.send(socket, {
      type: "sync",
      view: game.project(identity?.seatId ?? null, Date.now()),
      control,
      receipts,
    });
    if (identity && control.write) this.demoteOtherTabs(socket, identity.seatId, control.generation);
  }

  private demoteOtherTabs(current: WebSocket, seatId: SeatId, generation: number) {
    for (const socket of this.ctx.getWebSockets(`seat:${seatId}`)) {
      if (socket === current) continue;
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      if (!attachment?.control.write) continue;
      attachment.control = { write: false, generation };
      socket.serializeAttachment(attachment);
      this.send(socket, { type: "control", control: attachment.control });
    }
  }

  private acknowledge(socket: WebSocket, attachment: SocketAttachment, version: number) {
    if (version !== attachment.sentVersion || version === attachment.seenVersion) return;
    attachment.seenVersion = version;
    socket.serializeAttachment(attachment);
    // A hibernated connection can acknowledge a version sent by the previous instance.
    this.latestGame ??= this.readRoom()?.game ?? null;
    if (this.latestGame && this.latestGame.snapshot.version > version) this.publish(socket, attachment, this.latestGame);
  }

  private receipt(gameId: string, seatId: SeatId, id: string) {
    return this.sql.exec<{ fingerprint: string; receipt: string }>(
      "SELECT fingerprint, receipt FROM receipts WHERE game_id = ? AND seat_id = ? AND command_id = ?",
      gameId, seatId, id,
    ).toArray()[0];
  }

  private async command(socket: WebSocket, attachment: SocketAttachment, command: PlatformCommand) {
    const result = await this.ctx.storage.transaction(async (): Promise<{ receipt: Receipt; state?: ActiveGame } | null> => {
      const room = this.readRoom();
      if (!room) return null;

      const { game } = room;
      const state = game.snapshot;
      const deny = (error: Extract<Receipt, { ok: false }>["error"]): Receipt => ({
        id: command.id, version: state.version, ok: false, error,
      });
      const identity = attachment.identity;
      if (!identity) return { receipt: deny("not-allowed") };
      const member = this.readMember(identity.sessionHash);
      if (!member || member.seat_id !== identity.seatId) return null;
      if (!attachment.control.write || attachment.control.generation !== member.generation ||
          attachment.tabId !== member.controller_tab) return { receipt: deny("no-control") };

      if (command.gameId !== state.gameId) return { receipt: deny("wrong-game") };
      const fingerprint = JSON.stringify(command);
      const saved = this.receipt(command.gameId, identity.seatId, command.id);
      if (saved) {
        return {
          receipt: saved.fingerprint === fingerprint
            ? JSON.parse(saved.receipt) as Receipt
            : deny("command-conflict"),
        };
      }

      const input = ruleInput();
      const resolution = game.apply(identity.seatId, command, input);
      const receipt: Receipt = resolution.ok
        ? { id: command.id, version: resolution.state.snapshot.version, ok: true }
        : deny(resolution.error);
      if (resolution.ok) {
        await this.commitAction(resolution.state.snapshot, identity.seatId, command.action.type, input.now);
      }
      this.sql.exec(
        "INSERT INTO receipts (game_id, seat_id, command_id, fingerprint, receipt) VALUES (?, ?, ?, ?, ?)",
        state.gameId, identity.seatId, command.id, fingerprint, JSON.stringify(receipt),
      );
      return { receipt, ...(resolution.ok ? { state: resolution.state } : {}) };
    });

    if (!result) {
      this.closeSocket(socket, 4003, "Seat session changed");
      return;
    }
    // The output gate releases sends only after pending SQLite writes are durable.
    this.send(socket, { type: "receipt", receipt: result.receipt });
    if (result.state) this.broadcast(result.state);
  }

  // Called inside the same transaction as the command or alarm that advanced the snapshot.
  private async commitAction(state: GameSnapshot, seat: SeatId, kind: string, now: number) {
    this.writeVersion(state, seat, kind, now);
    if (isPractice(state)) {
      this.sql.exec("DELETE FROM computer_turn");
      if (nextComputerSeat(state) !== null) {
        const due = now + (kind === "roll" ? 1250 : 580);
        this.sql.exec("INSERT INTO computer_turn (singleton, version, due_at) VALUES (1, ?, ?)", state.version, due);
        await this.ctx.storage.setAlarm(due);
        return;
      }
      await this.ctx.storage.deleteAlarm();
    }
    if (state.phase === "finished") {
      const purgeAt = now + FINISHED_ROOM_RETENTION_MS;
      this.sql.exec("UPDATE room_retention SET purge_at = ? WHERE singleton = 1", purgeAt);
      await this.ctx.storage.setAlarm(purgeAt);
    }
  }

  async alarm() {
    const advanced = await this.ctx.storage.transaction(async () => {
      const pending = this.sql.exec<{ version: number; due_at: number }>(
        "SELECT version, due_at FROM computer_turn WHERE singleton = 1",
      ).toArray()[0];
      if (!pending) return null;
      const input = ruleInput();
      if (pending.due_at > input.now) {
        await this.ctx.storage.setAlarm(pending.due_at);
        return null;
      }
      const state = this.readRoom()?.game.snapshot;
      if (!state || state.version !== pending.version || !isPractice(state)) return null;
      const move = playComputer(state, input);
      if (!move) return null;
      await this.commitAction(move.state, move.seat, move.action.type, input.now);
      return restoreGame(move.state);
    });
    if (advanced) {
      this.broadcast(advanced);
      return;
    }
    const purgeAt = this.sql.exec<{ purge_at: number | null }>(
      "SELECT purge_at FROM room_retention WHERE singleton = 1",
    ).toArray()[0]?.purge_at;
    if (purgeAt == null) return;
    if (purgeAt > Date.now()) {
      await this.ctx.storage.setAlarm(purgeAt);
      return;
    }
    const purged = this.ctx.storage.transactionSync(() => {
      if (this.readRoom()?.game.snapshot.phase !== "finished") return false;
      this.sql.exec(`
        DELETE FROM computer_turn;
        DELETE FROM receipts;
        DELETE FROM events;
        DELETE FROM member_tabs;
        DELETE FROM members;
        DELETE FROM room;
        DELETE FROM room_retention;
      `);
      return true;
    });
    if (purged) {
      this.latestGame = null;
      for (const socket of this.ctx.getWebSockets()) this.closeSocket(socket, 4004, "Room expired");
    }
  }

  private broadcast(game: ActiveGame) {
    const latest = this.rememberGame(game);
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      if (attachment) this.publish(socket, attachment, latest);
    }
  }

  private publish(socket: WebSocket, attachment: SocketAttachment, game: ActiveGame) {
    const { version } = game.snapshot;
    if (attachment.sentVersion === null || attachment.seenVersion !== attachment.sentVersion ||
        version <= attachment.sentVersion || socket.readyState !== WebSocket.OPEN) return;

    const identity = attachment.identity;
    if (identity && this.readMember(identity.sessionHash)?.seat_id !== identity.seatId) {
      this.closeSocket(socket, 4003, "Seat session changed");
      return;
    }
    attachment.sentVersion = version;
    socket.serializeAttachment(attachment);
    this.send(socket, { type: "snapshot", view: game.project(identity?.seatId ?? null, Date.now()) });
  }

  private send(socket: WebSocket, message: ServerMessage) {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      this.closeSocket(socket, 1011, "Connection interrupted");
    }
  }

  private closeSocket(socket: WebSocket, code: number, reason: string) {
    try {
      socket.close(code, reason);
    } catch {
      // The peer can finish closing before a queued event is delivered.
    }
  }
}
