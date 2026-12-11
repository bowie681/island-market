import type { RuleInput } from "../platform/contracts";

const ROOM_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const ROOM_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
export const ACCESS_KEY = /^[a-f0-9]{32}$/;
const SESSION_TOKEN = /^[a-f0-9]{64}$/;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function uniformInt(maxExclusive: number): number {
  const range = 2 ** 32;
  if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > range) {
    throw new RangeError("Invalid random range");
  }
  const cutoff = range - (range % maxExclusive);
  const draw = new Uint32Array(1);
  do {
    crypto.getRandomValues(draw);
  } while (draw[0] >= cutoff);
  return draw[0] % maxExclusive;
}

export function ruleInput(): RuleInput {
  return {
    now: Date.now(),
    random: { int: uniformInt, id: () => crypto.randomUUID() },
  };
}

export function roomCode(): string {
  return Array.from({ length: 8 }, () => ROOM_ALPHABET[uniformInt(ROOM_ALPHABET.length)]).join("");
}

export function accessKey(): string {
  return randomHex(16);
}

export async function digest(secret: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return hex(new Uint8Array(hash));
}

export async function newCredentials() {
  const token = randomHex(32);
  const recoveryKey = accessKey();
  const [sessionHash, recoveryHash] = await Promise.all([digest(token), digest(recoveryKey)]);
  return { token, recoveryKey, hashes: { sessionHash, recoveryHash } };
}

export function protectedOrigin(url: URL): boolean {
  return url.protocol === "https:" ||
    (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
}

function cookieName(code: string, secure: boolean): string {
  return `${secure ? "__Host-" : ""}island-seat-${code}`;
}

export async function sessionHash(request: Request, code: string): Promise<string | null> {
  const secure = new URL(request.url).protocol === "https:";
  const name = cookieName(code, secure);
  for (const entry of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value] = entry.trim().split("=");
    if (key === name && value && SESSION_TOKEN.test(value)) return digest(value);
  }
  return null;
}

export function seatCookie(code: string, token: string, url: URL): string {
  const secure = url.protocol === "https:";
  return `${cookieName(code, secure)}=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
