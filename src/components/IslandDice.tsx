import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DiceFaces, DiceScene } from "./IslandDiceScene";
import { createDiceSound } from "./IslandDiceSound";
import { DICE_ROLL_MS, FINAL_TAP_MS, FIRST_LANDING_MS, SECOND_LANDING_MS } from "./IslandDiceTiming";
import "./IslandDice.css";

export interface IslandDiceProps {
  roll: { id: string; dice: DiceFaces } | null;
  canRoll: boolean;
  onRoll: () => void | Promise<unknown>;
  reducedMotion?: boolean;
  disabled?: boolean;
  /** Changes on an authoritative reconnect snapshot. These faces are shown silently. */
  syncKey?: number | string;
}

function remembered(key: string) {
  try { return localStorage.getItem("island.dice." + key) === "1"; } catch { return false; }
}
function remember(key: string, enabled: boolean) {
  try { localStorage.setItem("island.dice." + key, enabled ? "1" : "0"); } catch { /* A private session can still play. */ }
}

const restFaces: DiceFaces = [1, 1];
export function IslandDice({ roll, canRoll, onRoll, disabled = false, reducedMotion = false, syncKey = 0 }: IslandDiceProps) {
  const [preferFlat, setPreferFlat] = useState(() => remembered("flat"));
  const [muted, setMuted] = useState(() => remembered("muted"));
  const [systemReduced, setSystemReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [tumble, setTumble] = useState<DiceFaces | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pad = useRef<HTMLButtonElement>(null);
  const scene = useRef<DiceScene | null>(null);
  const sound = useRef<ReturnType<typeof createDiceSound> | null>(null);
  const muteRef = useRef(muted);
  const currentFaces = useRef<DiceFaces>(roll?.dice ?? restFaces);
  const previous = useRef({ id: roll?.id ?? null, syncKey });
  const timers = useRef<number[]>([]);
  const pending = useRef(false);
  const waitTimer = useRef(0);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const simpleMotion = reducedMotion || systemReduced;
  const useCanvas = !preferFlat && !simpleMotion && !failed;
  const currentId = roll?.id ?? null;
  const faces = roll?.dice ?? restFaces;

  function stopEffects() {
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    setPlaying(false);
    setTumble(null);
  }
  function clearWait() {
    window.clearTimeout(waitTimer.current);
    pending.current = false;
    setWaiting(false);
  }
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => setSystemReduced(query.matches);
    query.addEventListener("change", changed);
    const audio = createDiceSound();
    sound.current = audio;
    const unlock = () => { if (!muteRef.current) audio.unlock(); };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    function visibility() {
      if (!document.hidden) return;
      stopEffects();
      drag.current = null;
      setPressed(false);
      scene.current?.settle(currentFaces.current);
    }
    document.addEventListener("visibilitychange", visibility);
    return () => {
      query.removeEventListener("change", changed);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      timers.current.forEach(window.clearTimeout);
      window.clearTimeout(waitTimer.current);
      audio.dispose();
      sound.current = null;
    };
  }, []);

  useEffect(() => {
    setReady(false);
    const element = canvas.current;
    if (!useCanvas || !element) return;
    const controller = new AbortController();
    function unavailable() {
      if (!controller.signal.aborted) setFailed(true);
    }
    void import("./IslandDiceScene")
      .then(({ createDiceScene }) => controller.signal.aborted ? null : createDiceScene(element, controller.signal, unavailable))
      .then(dice => {
        if (!dice) return;
        if (controller.signal.aborted) { dice.dispose(); return; }
        scene.current = dice;
        dice.settle(currentFaces.current);
        setReady(true);
      }).catch(unavailable);
    return () => {
      controller.abort();
      scene.current = null;
    };
  }, [useCanvas]);

  useEffect(() => {
    const prior = previous.current;
    previous.current = { id: currentId, syncKey };
    currentFaces.current = faces;
    const changed = prior.id !== currentId;
    const recovered = prior.syncKey !== syncKey;
    if (!changed && !recovered && !simpleMotion) return;
    clearWait();
    stopEffects();
    if (!currentId || !changed || recovered || document.hidden) {
      scene.current?.settle(faces);
      return;
    }
    const impact = (index: number, volume?: number) => {
      if (!muteRef.current && !document.hidden) sound.current?.hit(index, volume);
    };
    if (simpleMotion) {
      scene.current?.settle(faces);
      timers.current = [window.setTimeout(() => impact(2), 80)];
      return;
    }
    scene.current?.play(faces);
    setPlaying(true);
    setTumble([3, 6]);
    timers.current = [
      window.setTimeout(() => impact(0, .45), 105),
      window.setTimeout(() => setTumble([5, 2]), 140),
      window.setTimeout(() => setTumble([2, 4]), 285),
      window.setTimeout(() => impact(1), FIRST_LANDING_MS),
      window.setTimeout(() => setTumble([faces[0], 5]), FIRST_LANDING_MS),
      window.setTimeout(() => impact(0, .82), SECOND_LANDING_MS),
      window.setTimeout(() => setTumble(null), SECOND_LANDING_MS),
      window.setTimeout(() => impact(2, .8), FINAL_TAP_MS),
      window.setTimeout(() => setPlaying(false), DICE_ROLL_MS),
    ];
  }, [currentId, syncKey, simpleMotion]);

  useEffect(() => {
    if (!canRoll || disabled) {
      clearWait();
      const activeDrag = drag.current;
      if (activeDrag) {
        drag.current = null;
        if (pad.current?.hasPointerCapture(activeDrag.id)) pad.current.releasePointerCapture(activeDrag.id);
        scene.current?.lift(0, 0);
      }
      setPressed(false);
      if (pad.current) pad.current.style.setProperty("--dice-shift", "0px");
    }
  }, [canRoll, disabled]);

  function submit() {
    if (!canRoll || disabled || pending.current) return;
    if (!muteRef.current) sound.current?.unlock();
    pending.current = true;
    setWaiting(true);
    // A lost connection can postpone a receipt. The room still validates the phase and deduplicates its command.
    waitTimer.current = window.setTimeout(clearWait, 4500);
    try {
      const reply = onRoll();
      if (reply) void Promise.resolve(reply).catch(clearWait);
    } catch { clearWait(); }
  }
  function down(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || drag.current || pending.current) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPressed(true);
    if (!simpleMotion) scene.current?.lift(.7, 0);
  }
  function move(event: ReactPointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId || simpleMotion) return;
    const drift = Math.max(-1, Math.min(1, (event.clientX - start.x) / 65));
    const strength = Math.min(1, .7 + Math.abs(event.clientY - start.y) / 120);
    event.currentTarget.style.setProperty("--dice-shift", (drift * 6).toFixed(1) + "px");
    scene.current?.lift(strength, drift);
  }
  function release(event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    event.currentTarget.style.setProperty("--dice-shift", "0px");
    setPressed(false);
    scene.current?.lift(0, 0);
    if (commit) submit();
  }
  function toggleSound() {
    const value = !muted;
    muteRef.current = value;
    remember("muted", value);
    setMuted(value);
    if (!value) sound.current?.unlock();
  }
  function toggleView() {
    const value = !preferFlat && !failed;
    remember("flat", value);
    setFailed(false);
    setPreferFlat(value);
  }
  return <section className="island-dice" aria-label="骰盘" data-view={ready && useCanvas ? "3d" : "2d"}
      data-motion={playing ? "rolling" : "rest"} data-roll-id={currentId ?? ""}>
    <button ref={pad} type="button" className="island-dice__pad" aria-label="投骰"
        disabled={!canRoll || disabled || waiting} data-pressed={pressed && !simpleMotion}
        onPointerDown={down} onPointerMove={move} onPointerUp={e => release(e, true)}
        onPointerCancel={e => release(e, false)} onLostPointerCapture={e => release(e, false)}
        onClick={e => { if (e.detail === 0) submit(); }}>
      {useCanvas && <canvas ref={canvas} className="island-dice__canvas" aria-hidden="true" />}
      {(!ready || !useCanvas) && <span className="island-dice__flat" key={currentId} aria-hidden="true">
        {(tumble ?? faces).map((v, i) => <img key={i} draggable={false} alt="" src={"/assets/island/svg/board/dice_" + v + ".svg"} />)}
      </span>}
    </button>
    <div className="island-dice__caption">
      <span role="status" aria-live="polite">{waiting ? "正在投骰…" : pressed ? "松手投骰" : canRoll && !disabled ? "按住或轻点投骰" : roll ? faces[0] + " + " + faces[1] + " = " + (faces[0] + faces[1]) : "尚未投骰"}</span>
      <div className="island-dice__settings">
        {!simpleMotion && <button type="button" onClick={toggleView} aria-label={useCanvas ? "使用轻量骰子" : "使用三维骰子"}>{useCanvas ? "切换 2D" : "切换 3D"}</button>}
        <button type="button" onClick={toggleSound} aria-label={muted ? "打开骰子音效" : "关闭骰子音效"} aria-pressed={!muted}>{muted ? "静音" : "有声"}</button>
      </div>
    </div>
  </section>;
}

export default IslandDice;
