import type { JoinedSession, Session } from "../shared/protocol";
import type { SeatCount } from "../shared/model";

export const ROOM_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

export function roomApi(code: string, endpoint: string) {
  return `/api/rooms/${encodeURIComponent(code)}/${endpoint}`;
}

export async function roomRequest<T>(path: string, payload?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    signal,
    ...(payload === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new Error(typeof body?.error === "string" ? body.error : "服务暂时无法连接，请重试。");
  }
  return response.json() as Promise<T>;
}

export function createRoom(name: string, mapId: string, seatCount: SeatCount = 4, practice = false) {
  return roomRequest<JoinedSession>("/api/rooms", { name, mapId, ...(practice && { practice }), ...(seatCount === 4 ? {} : { seatCount }) });
}

export function createNumberRoom(name: string, seatCount: SeatCount) {
  return roomRequest<JoinedSession>("/api/rooms", { name, gameKind: "number-cove", seatCount });
}

export function sessionFor(code: string, signal: AbortSignal) {
  return roomRequest<Session>(roomApi(code, "session"), undefined, signal);
}

export function roomPath(code: string) {
  return `/room/${code}`;
}

export function inviteUrl(code: string, invite: string) {
  return new URL(`${roomPath(code)}?invite=${encodeURIComponent(invite)}`, location.origin).href;
}
