import { DiceHeading } from "./DiceHeading";
import { useLayoutEffect, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DiceFaces, DiceScene } from "./IslandDiceScene";
import { createDiceSound } from "./IslandDiceSound";
import { DICE_ROLL_MS, FINAL_TAP_MS, FIRST_LANDING_MS, SECOND_LANDING_MS } from "./IslandDiceTiming";
import { usePhoneShake } from "./usePhoneShake";
import "./IslandDice.css";

export interface IslandDiceProps {
  roll: { id: string; dice: DiceFaces } | null;
  canRoll: boolean;
  onLanded?: (id: string) => void;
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
export function IslandDice({ roll, canRoll, onRoll, onLanded, disabled = false, reducedMotion = false, syncKey = 0 }: IslandDiceProps) {
  const [preferFlat, setPreferFlat] = useState(() => remembered("flat"));
  const [muted, setMuted] = useState(() => remembered("muted"));
  const [systemReduced, setSystemReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [flatDuringRoll, setFlatDuringRoll] = useState(false);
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
  const drag = useRef<{ id: number; x: number; y: number; lastX: number; lastY: number } | null>(null);
  const lastRattle = useRef(-Infinity);
  const rattleClip = useRef(0);
  const simpleMotion = reducedMotion || systemReduced;
  const useCanvas = !preferFlat && !simpleMotion && !failed;
  const currentId = roll?.id ?? null;
  const faces = roll?.dice ?? restFaces;
  function rattle() {
    const now = performance.now();
    if (muteRef.current || now - lastRattle.current < 100) return;
    lastRattle.current = now;
    sound.current?.hit(rattleClip.current, .55);
    rattleClip.current = 1 - rattleClip.current;
  }
  function moveDice(dx: number, dy: number, lifted: boolean) {
    const x = Math.max(-35, Math.min(35, dx));
    const y = Math.max(-23, Math.min(23, dy));
    pad.current?.style.setProperty("--dice-x", x + "px");
    pad.current?.style.setProperty("--dice-y", y + "px");
    scene.current?.lift(lifted ? 1 : 0, x / 35, y / 23);
  }
  const phone = usePhoneShake(canRoll && !disabled && !waiting && !pressed, syncKey,
    (x, y) => {
      if (!simpleMotion) moveDice(x * 1.8, -y * 1.3, true);
      rattle();
    },
    () => { if (!drag.current) moveDice(0, 0, false); },
    submit);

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
      moveDice(0, 0, false);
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

  useLayoutEffect(() => {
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
      onLanded?.(currentId);
      timers.current = [window.setTimeout(() => impact(2), 80)];
      return;
    }
    setFlatDuringRoll(!scene.current);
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
      window.setTimeout(() => {
        scene.current?.settle(faces);
        setPlaying(false);
        onLanded?.(currentId);
      }, DICE_ROLL_MS),
    ];
  }, [currentId, syncKey, simpleMotion]);

  useEffect(() => {
    if (!canRoll || disabled) {
      clearWait();
      const activeDrag = drag.current;
      if (activeDrag) {
        drag.current = null;
        if (pad.current?.hasPointerCapture(activeDrag.id)) pad.current.releasePointerCapture(activeDrag.id);
        moveDice(0, 0, false);
      }
      setPressed(false);
    }
  }, [canRoll, disabled]);

  function submit() {
    if (!canRoll || disabled || pending.current || document.hidden) return;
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
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPressed(true);
    if (!simpleMotion) moveDice(0, 0, true);
  }
  function move(event: ReactPointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    if (!simpleMotion) moveDice(event.clientX - start.x, event.clientY - start.y, true);
    if (Math.hypot(event.clientX - start.lastX, event.clientY - start.lastY) >= 8) {
      rattle();
      start.lastX = event.clientX;
      start.lastY = event.clientY;
    }
  }
  function release(event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setPressed(false);
    moveDice(0, 0, false);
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
  let caption = roll ? `${faces[0]} + ${faces[1]} = ${faces[0] + faces[1]}` : "尚未投骰";
  if (canRoll && !disabled) caption = phone.enabled ? "摇动手机，停稳投骰" : "轻点骰盘，或滑动后松手";
  if (phone.shaking) caption = "停稳后投骰";
  if (pressed) caption = "松手投骰";
  if (waiting || playing) caption = "正在投骰…";
  const showCanvas = ready && useCanvas && !(playing && flatDuringRoll);
  return <form id="table-roll" onSubmit={event => { event.preventDefault(); submit(); }} className="island-dice" aria-label="骰盘" data-view={showCanvas ? "3d" : "2d"}
      data-motion={playing ? "rolling" : "rest"} data-roll-id={currentId ?? ""}>
    <DiceHeading rolling={playing} total={roll && !playing ? faces[0] + faces[1] : undefined} />
    <button ref={pad} type="button" className="island-dice__pad" aria-label="投骰"
        disabled={!canRoll || disabled || waiting} data-pressed={(pressed || phone.shaking) && !simpleMotion}
        onContextMenu={e => e.preventDefault()}
        onPointerDown={down} onPointerMove={move} onPointerUp={e => release(e, true)}
        onPointerCancel={e => release(e, false)} onLostPointerCapture={e => release(e, false)}
        onClick={e => { if (e.detail === 0) submit(); }}>
      {useCanvas && <canvas ref={canvas} style={{ visibility: showCanvas ? "visible" : "hidden" }} className="island-dice__canvas" aria-hidden="true" />}
      {!showCanvas && <span className="island-dice__flat" key={currentId} aria-hidden="true">
        {(tumble ?? faces).map((v, i) => <img key={i} draggable={false} alt="" src={"/assets/island/svg/board/dice_" + v + ".svg"} />)}
      </span>}
    </button>
    <div className="island-dice__caption">
      <span role="status" aria-live="polite">{caption}</span>
      <div className="island-dice__settings">
        {!simpleMotion && <button type="button" onClick={toggleView} aria-label={useCanvas ? "使用轻量骰子" : "使用三维骰子"}>{useCanvas ? "切换 2D" : "切换 3D"}</button>}
        <button type="button" onClick={toggleSound} aria-label={muted ? "打开骰子音效" : "关闭骰子音效"} aria-pressed={!muted}>{muted ? "静音" : "有声"}</button>
      </div>
    </div>
    {canRoll && <div className="island-dice__settings">
      <button type="button" aria-pressed={phone.enabled} disabled={phone.requesting || disabled}
        onClick={() => { if (!muted) sound.current?.unlock(); void phone.toggle(); }}>摇手机投骰</button>
      {phone.notice && <small role="status">{phone.notice}</small>}
    </div>}
  </form>;
}

export default IslandDice;
