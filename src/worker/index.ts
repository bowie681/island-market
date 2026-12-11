import { z } from "zod";
import { isUnsupportedSnapshot, supportsRoomSetup } from "../platform/games";
import type { RoomSetup } from "../platform/contracts";
import { seatCountSchema, UNSUPPORTED_ROOM_MESSAGE } from "../shared/protocol";
import type { JoinedSession, Session } from "../shared/protocol";
import { IslandRoom, type Env } from "./room";
import {
  ACCESS_KEY, ROOM_CODE, accessKey, digest, newCredentials, protectedOrigin, roomCode, seatCookie, sessionHash,
} from "./security";

export { IslandRoom };

const playerName = z.string().trim().min(1).max(24)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
const key = z.string().trim().regex(ACCESS_KEY);
const createBody = z.union([
  z.strictObject({ name: playerName, gameKind: z.literal("island").optional(),
    practice: z.boolean().optional(), mapId: z.string().min(1).max(80), seatCount: seatCountSchema.optional() }),
  z.strictObject({ name: playerName, gameKind: z.literal("number-cove"), seatCount: seatCountSchema }),
]);
const joinBody = z.strictObject({ name: playerName, invite: key });
const recoverBody = z.strictObject({ recoveryKey: key });

function json(value: unknown, status = 200, cookie?: string): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(value, { status, headers });
}

function error(message: string, status: number): Response {
  return json({ error: message }, status);
}

async function readJson(request: Request): Promise<unknown> {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      bytes += value.byteLength;
      if (bytes > 4096) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function createRoom(request: Request, url: URL, env: Env) {
  const values = createBody.safeParse(await readJson(request));
  if (!values.success) return error("请检查昵称、游戏、人数和地图。", 400);
  const { name } = values.data;
  const setup: RoomSetup = values.data.gameKind === "number-cove"
    ? { gameKind: "number-cove", seatCount: values.data.seatCount }
    : { gameKind: "island", mapId: values.data.mapId, practice: values.data.practice, seatCount: values.data.seatCount ?? 4 };
  if (!supportsRoomSetup(setup)) return error("请选择与人数相符的地图。", 400);

  const credentials = await newCredentials();
  const invite = accessKey();
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = roomCode();
    const session = await env.ROOMS.getByName(code).createRoom(setup, name, invite, credentials.hashes);
    if (!session) continue;
    const body: JoinedSession = { kind: "player", roomCode: code, ...session, recoveryKey: credentials.recoveryKey };
    return json(body, 201, seatCookie(code, credentials.token, url));
  }
  return error("暂时无法创建房间，请重试。", 503);
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
  if (!protectedOrigin(url)) return error("请使用 HTTPS 打开游戏。", 403);

  const method = request.method;
  if (method === "POST" && request.headers.get("Origin") !== url.origin) {
    return error("请从游戏页面提交。", 403);
  }
  if (url.pathname === "/api/rooms" && method === "POST") return createRoom(request, url, env);

  const [, api, rooms, rawCode, operation, ...tail] = url.pathname.split("/");
  const code = rawCode?.toUpperCase() ?? "";
  if (api !== "api" || rooms !== "rooms" || !ROOM_CODE.test(code) || tail.length !== 0) {
    return error("找不到这张桌。", 404);
  }
  const room = env.ROOMS.getByName(code);

  if (operation === "ws" && method === "GET") {
    if (request.headers.get("Origin") !== url.origin) return error("请从游戏页面连接。", 403);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return error("此入口需要实时连接。", 426);
    const isPublic = url.searchParams.get("view") === "public";
    const headers = new Headers({ Upgrade: "websocket" });
    if (isPublic) {
      headers.set("X-Island-View", "public");
    } else {
      const hash = await sessionHash(request, code);
      if (!hash) return error("请先入座或恢复席位。", 401);
      headers.set("X-Island-Session", hash);
    }
    return room.fetch(new Request("https://room.internal/ws", { headers }));
  }
  if (operation === "session" && method === "GET") {
    const hash = url.searchParams.get("view") === "public" ? null : await sessionHash(request, code);
    const result = await room.getSession(hash);
    if (!result) return error("找不到这张桌。", 404);
    const body: Session = result.session
      ? { kind: "player", roomCode: code, ...result.session }
      : { kind: "guest", roomCode: code, ...(result.gameKind === "number-cove" ? { gameKind: result.gameKind } : {}) };
    return json(body);
  }
  if (operation === "join" && method === "POST") {
    const body = joinBody.safeParse(await readJson(request));
    if (!body.success) return error("请填写昵称并从有效邀请链接入座。", 400);
    const [hash, credentials] = await Promise.all([sessionHash(request, code), newCredentials()]);
    const result = await room.joinRoom(body.data.name, body.data.invite, hash, credentials.hashes);
    if (result.status === "missing") return error("找不到这张桌。", 404);
    if (result.status === "invalid-invite") return error("邀请无效，请向房主索取链接。", 403);
    if (result.status === "unavailable") return error("这张桌已满员或已经开局。", 409);
    const joined: JoinedSession = {
      kind: "player", roomCode: code, ...result.session, recoveryKey: credentials.recoveryKey,
    };
    return result.status === "joined"
      ? json(joined, 201, seatCookie(code, credentials.token, url))
      : json(joined);
  }
  if (operation === "recover" && method === "POST") {
    const body = recoverBody.safeParse(await readJson(request));
    if (!body.success) return error("请输入有效的恢复码。", 400);
    const [hash, credentials] = await Promise.all([digest(body.data.recoveryKey), newCredentials()]);
    const session = await room.recoverSeat(hash, credentials.hashes);
    if (!session) return error("恢复码无效或已使用。", 403);
    const joined: JoinedSession = { kind: "player", roomCode: code, ...session, recoveryKey: credentials.recoveryKey };
    return json(joined, 200, seatCookie(code, credentials.token, url));
  }
  if (operation === "recovery-key" && method === "POST") {
    const hash = await sessionHash(request, code);
    const recoveryKey = accessKey();
    if (!hash || !await room.rotateRecoveryKey(hash, await digest(recoveryKey))) {
      return error("请先入座或恢复席位。", 401);
    }
    return json({ recoveryKey });
  }
  return error("这个入口不存在。", 404);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (cause) {
      if (isUnsupportedSnapshot(cause)) return error(UNSUPPORTED_ROOM_MESSAGE, 409);
      return error("房间服务暂时无法响应，请重试。", 503);
    }
  },
} satisfies ExportedHandler<Env>;
