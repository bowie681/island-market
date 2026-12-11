import { useEffect, useRef, useState } from "react";
import { createStore, del, getMany, keys, set } from "idb-keyval";
import type {
  ClientMessage, Control, PlatformAction, PlatformCommand, PlatformView, Receipt, SeatSession, ServerMessage,
} from "../shared/protocol";
import { ERROR_MESSAGES, UNSUPPORTED_ROOM_MESSAGE } from "../shared/protocol";
import { roomApi, sessionFor } from "./http";

type Connection = "connecting" | "ready" | "reconnecting";
interface RoomState {
  connection: Connection;
  control: Control;
  view: PlatformView | null;
  clockOffset: number;
  syncKey: number;
  pending: boolean;
  message: string;
  credentialLost: boolean;
}
interface StoredAction {
  command: PlatformCommand;
  queuedAt: number;
}

const INITIAL: RoomState = {
  connection: "connecting",
  control: { write: false, generation: 0 },
  view: null,
  clockOffset: 0,
  syncKey: 0,
  pending: false,
  message: "",
  credentialLost: false,
};

const outbox = createStore("island-market", "pending");

function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function tabIdentifier(room: string) {
  const key = `island-tab-${room}`;
  try {
    const id = sessionStorage.getItem(key) ?? newId();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return newId();
  }
}

class RoomLink {
  private state = { ...INITIAL };
  private socket: WebSocket | null = null;
  private stopped = false;
  private unavailable = false;
  private handshake: number | undefined;
  private retry: number | undefined;
  private pongDeadline: number | undefined;
  private heartbeat: number | undefined;
  private attempting = 0;
  private synced = false;
  private pending = new Map<string, StoredAction>();
  private persisting = false;
  private awaitingVersion = 0;
  private override = false;
  private storageProblem = false;
  private sessionCheck: AbortController | null = null;
  private outboxPrefix: string | null;
  private tabId: string;

  constructor(
    private roomCode: string,
    private session: SeatSession | null,
    private publish: (state: RoomState) => void,
  ) {
    this.tabId = tabIdentifier(roomCode);
    this.outboxPrefix = session ? `${session.gameId}:${session.seatId}:` : null;
  }

  start() {
    window.addEventListener("offline", this.offline);
    window.addEventListener("online", this.online);
    window.addEventListener("pageshow", this.foreground);
    document.addEventListener("visibilitychange", this.foreground);
    this.heartbeat = window.setInterval(this.foreground, 18_000);
    this.open();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener("offline", this.offline);
    window.removeEventListener("online", this.online);
    window.removeEventListener("pageshow", this.foreground);
    document.removeEventListener("visibilitychange", this.foreground);
    window.clearInterval(this.heartbeat);
    window.clearTimeout(this.retry);
    this.sessionCheck?.abort();
    this.detach();
  }

  reconnect = (takeControl = false) => {
    if (this.stopped || this.unavailable || this.state.credentialLost) return;
    this.override ||= takeControl;
    this.attempting = 0;
    window.clearTimeout(this.retry);
    this.sessionCheck?.abort();
    this.detach();
    this.update({ connection: this.state.view ? "reconnecting" : "connecting" });
    this.open();
  };

  private update(patch: Partial<RoomState>) {
    if (this.stopped) return;
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
  }

  private isCurrent(socket: WebSocket) {
    return !this.stopped && socket === this.socket;
  }

  private detach() {
    const socket = this.socket;
    this.socket = null;
    this.synced = false;
    window.clearTimeout(this.handshake);
    window.clearTimeout(this.pongDeadline);
    this.pongDeadline = undefined;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000);
  }

  private offline = () => {
    this.detach();
    this.update({ connection: "reconnecting" });
  };

  private online = () => this.reconnect();

  private foreground = () => {
    if (this.stopped || document.visibilityState !== "visible") return;
    if (!navigator.onLine) return;
    if (!this.socket) {
      this.reconnect();
      return;
    }
    if (!this.synced || this.pongDeadline !== undefined) return;
    const socket = this.socket;
    if (socket.readyState !== WebSocket.OPEN) {
      this.reconnect();
      return;
    }
    socket.send("ping");
    this.pongDeadline = window.setTimeout(() => {
      if (this.isCurrent(socket)) this.reconnect();
    }, 1900);
  };

  private schedule() {
    if (this.stopped || this.unavailable || !navigator.onLine || this.state.credentialLost) return;
    window.clearTimeout(this.retry);
    const delay = Math.min(4_000, 180 * 2 ** this.attempting) + Math.random() * 140;
    this.attempting += 1;
    this.retry = window.setTimeout(() => this.open(), delay);
  }

  private async restorePending() {
    if (!this.outboxPrefix) return [];
    const prefix = this.outboxPrefix;
    try {
      const ids = (await keys<string>(outbox)).filter((key) => key.startsWith(prefix));
      const saved = await getMany<StoredAction>(ids, outbox);
      for (const record of saved) {
        if (record && record.command.gameId === this.session?.gameId) {
          this.pending.set(record.command.id, record);
        }
      }
      this.storageProblem = false;
    } catch {
      this.storageProblem = true;
      this.update({ message: "无法读取本机待确认操作。请在允许网站存储的浏览器中打开房间。" });
    }
    return [...this.pending.values()]
      .sort((first, second) => first.queuedAt - second.queuedAt)
      .slice(0, 24)
      .map(({ command }) => command.id);
  }

  private open() {
    if (this.stopped || this.unavailable || !navigator.onLine || this.socket) return;
    const url = new URL(roomApi(this.roomCode, "ws"), location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (!this.session) url.searchParams.set("view", "public");
    const socket = new WebSocket(url);
    this.socket = socket;
    this.handshake = window.setTimeout(() => {
      if (!this.isCurrent(socket)) return;
      this.detach();
      this.update({ connection: "reconnecting" });
      this.schedule();
    }, 7_000);
    socket.onopen = () => {
      void this.restorePending().then((pendingIds) => {
        if (!this.isCurrent(socket)) return;
        this.send({
          type: "hello",
          tabId: this.tabId,
          gameId: this.session?.gameId ?? this.state.view?.gameId,
          seenVersion: this.state.view?.version,
          pendingIds,
          takeControl: this.override || undefined,
        });
      });
    };
    socket.onmessage = ({ data }) => {
      if (!this.isCurrent(socket) || typeof data !== "string") return;
      if (this.pongDeadline !== undefined) {
        window.clearTimeout(this.pongDeadline);
        this.pongDeadline = undefined;
      }
      if (data === "pong") return;
      try {
        this.receive(JSON.parse(data) as ServerMessage);
      } catch {
        this.update({ message: "收到的局面无法读取，请刷新后重试。" });
        this.detach();
        this.update({ connection: "reconnecting" });
        this.schedule();
      }
    };
    socket.onclose = (event) => {
      if (!this.isCurrent(socket)) return;
      this.detach();
      if (event.code === 4003) {
        this.invalidateCredential();
        return;
      }
      if (event.code === 4004 || event.code === 4005) {
        this.unavailable = true;
        const message = event.code === 4005 ? UNSUPPORTED_ROOM_MESSAGE : "这张桌已关闭。";
        this.update({ ...INITIAL, message });
        return;
      }
      this.update({ connection: "reconnecting" });
      if (event.code === 1006 && this.session && navigator.onLine) void this.verifyCredential();
      else this.schedule();
    };
    // onclose handles retry for native WebSocket transport failures.
    socket.onerror = () => {};
  }

  private invalidateCredential() {
    this.pending.clear();
    this.update({ ...INITIAL, credentialLost: true, message: "此席位已转移或已退出，请用恢复码重新入座。" });
  }

  private async verifyCredential() {
    const controller = new AbortController();
    this.sessionCheck?.abort();
    this.sessionCheck = controller;
    const timeout = window.setTimeout(() => controller.abort(), 1800);
    try {
      const recovered = await sessionFor(this.roomCode, controller.signal);
      if (controller !== this.sessionCheck || this.stopped || this.socket) return;
      if (recovered.kind !== "player" || recovered.gameId !== this.session?.gameId ||
          recovered.seatId !== this.session.seatId) {
        this.invalidateCredential();
        return;
      }
    } catch {
      // A failed HTTP check may be the same network loss as the WebSocket close.
    } finally {
      window.clearTimeout(timeout);
    }
    if (controller === this.sessionCheck && !this.socket) this.schedule();
  }

  private send(message: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private intake(view: PlatformView) {
    const prior = this.state.view;
    const gameId = this.session?.gameId ?? prior?.gameId ?? view.gameId;
    const gameKind = this.session?.gameKind ?? prior?.gameKind ?? view.gameKind;
    const validPlayer = this.session && view.viewer === "player" && view.you.seatId === this.session.seatId;
    const validPublic = !this.session && view.viewer === "public";
    if (view.protocolVersion !== 1 || view.gameId !== gameId || view.gameKind !== gameKind ||
        (gameKind !== "island" && gameKind !== "number-cove") || (!validPlayer && !validPublic)) {
      throw new Error("Wrong room or role");
    }
    this.send({ type: "seen", version: view.version });
    if (prior && view.version < prior.version) return;
    this.update({ view, clockOffset: view.serverNow - Date.now() });
  }

  private receive(message: ServerMessage) {
    switch (message.type) {
      case "sync": {
        window.clearTimeout(this.handshake);
        this.attempting = 0;
        this.intake(message.view);
        this.synced = true;
        this.override = false;
        for (const receipt of message.receipts) this.complete(receipt);
        this.update({ connection: "ready", control: message.control, syncKey: this.state.syncKey + 1 });
        this.updatePending();
        this.replay();
        break;
      }
      case "snapshot":
        if (!this.synced) return;
        this.intake(message.view);
        this.updatePending();
        break;
      case "receipt":
        this.complete(message.receipt);
        this.updatePending();
        break;
      case "control":
        this.update({ control: message.control });
        this.updatePending();
        this.replay();
        break;
      case "retry":
        this.detach();
        this.update({ connection: "reconnecting" });
        this.schedule();
        break;
      case "error":
        this.update({ message: message.message });
        break;
    }
  }

  private complete(receipt: Receipt) {
    if (!this.pending.delete(receipt.id) || !this.outboxPrefix) return;
    void del(this.outboxPrefix + receipt.id, outbox).catch(() => {});
    if (receipt.ok) {
      this.awaitingVersion = Math.max(this.awaitingVersion, receipt.version);
    } else {
      this.update({ message: ERROR_MESSAGES[receipt.error] ?? "操作未完成，请按最新局面重试。" });
    }
  }

  private updatePending() {
    const awaiting = this.awaitingVersion > (this.state.view?.version ?? 0);
    this.update({ pending: this.state.control.write && (this.persisting || this.pending.size > 0 || awaiting) });
  }

  private replay() {
    if (!this.synced || !this.state.control.write) return;
    for (const { command } of [...this.pending.values()].sort((a, b) => a.queuedAt - b.queuedAt)) this.send(command);
  }

  sendAction = async (action: PlatformAction) => {
    const { connection, view, control, pending } = this.state;
    if (connection !== "ready" || view?.viewer !== "player" || !control.write || pending ||
        this.persisting || this.pending.size > 0 || !this.outboxPrefix) return;
    if (this.storageProblem) {
      this.update({ message: "本机存储暂不可用。请重连后再提交操作。" });
      return;
    }
    const command: PlatformCommand = {
      type: "command", id: newId(), gameId: view.gameId, phaseId: view.phaseId, action,
    };
    const record: StoredAction = { command, queuedAt: Date.now() };
    this.persisting = true;
    this.update({ pending: true, message: "" });
    try {
      await set(this.outboxPrefix + command.id, record, outbox);
      if (!this.stopped) {
        this.pending.set(command.id, record);
        if (this.synced && this.state.control.write) this.send(command);
      }
    } catch {
      this.update({ message: "未能保存待确认操作。请检查浏览器存储后重试。" });
    } finally {
      this.persisting = false;
      this.updatePending();
    }
  };

  clearMessage = () => this.update({ message: "" });
}

export function useRoom(roomCode: string, session: SeatSession | null) {
  const [state, setState] = useState(INITIAL);
  const ref = useRef<RoomLink | null>(null);
  useEffect(() => {
    const link = new RoomLink(roomCode, session, setState);
    ref.current = link;
    link.start();
    return () => {
      ref.current = null;
      link.stop();
    };
  }, [roomCode, session]);

  return {
    ...state,
    sendAction: (action: PlatformAction) => void ref.current?.sendAction(action),
    reconnect: () => ref.current?.reconnect(),
    takeControl: () => ref.current?.reconnect(true),
    clearMessage: () => ref.current?.clearMessage(),
  };
}

export type ActiveRoom = ReturnType<typeof useRoom>;

export function useRoomCountdown(
  { pausedRemainingMs, deadlineAt, serverNow }: Pick<PlatformView, "pausedRemainingMs" | "deadlineAt" | "serverNow">,
  clockOffset: number,
): number | null {
  const running = deadlineAt !== null && pausedRemainingMs === null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [running]);
  if (pausedRemainingMs !== null) return Math.ceil(pausedRemainingMs / 1000);
  if (deadlineAt === null) return null;
  return Math.ceil(Math.max(0, deadlineAt - Math.max(serverNow, now + clockOffset)) / 1000);
}
