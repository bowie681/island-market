import { useEffect, useState } from "react";
import { ROOM_CODE, sessionFor } from "./http";

const key = "island.lastRoom";

export function useRememberRoom(code: string, seated: boolean, finished: boolean) {
  useEffect(() => {
    if (!seated) return;
    try {
      if (!finished) localStorage.setItem(key, code);
      else if (localStorage.getItem(key) === code) localStorage.removeItem(key);
    } catch { /* Storage may be disabled. The room link still works. */ }
  }, [code, seated, finished]);
}

export function useRecentRoom() {
  const [room, setRoom] = useState("");
  useEffect(() => {
    let code: string | null;
    try { code = localStorage.getItem(key); }
    catch { return; }
    if (!code || !ROOM_CODE.test(code)) return;
    const controller = new AbortController();
    sessionFor(code, controller.signal).then(session => {
      if (session.kind === "player") setRoom(session.roomCode);
    }).catch(() => { /* Do not offer an unavailable room. */ });
    return () => controller.abort();
  }, []);
  return room;
}
