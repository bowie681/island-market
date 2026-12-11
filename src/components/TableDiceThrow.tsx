import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import type { Roll } from "../shared/model";
import { DICE_ROLL_MS } from "./IslandDiceTiming";
import "./TableDiceThrow.css";

// The two rotations bring the requested face to the front of the cube.
const faceTurns = [[0, 0], [0, -90], [90, 0], [-90, 0], [0, 90], [0, 180]] as const;

function Die({ value }: { value: number }) {
  const [x, y] = faceTurns[value - 1];
  return <span className="throw-die" aria-hidden="true">
    <span className="throw-cube" style={{ "--end-x": x + "deg", "--end-y": y + "deg" } as CSSProperties}>
      {faceTurns.map((_, index) => <span className="throw-face" key={index}>
        <img alt="" src={`/assets/island/svg/board/dice_${index + 1}.svg`} />
      </span>)}
    </span>
  </span>;
}

export function TableDiceThrow({ roll, syncKey, reducedMotion, panel }: {
  roll: Roll | null; syncKey: number; reducedMotion: boolean; panel: RefObject<HTMLElement | null>;
}) {
  const previous = useRef({ id: roll?.id, syncKey });
  const [phase, setPhase] = useState<"rolling" | "landed" | null>(null);
  const id = roll?.id;
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { id, syncKey };
    setPhase(null);
    if (!id || id === prior.id || syncKey !== prior.syncKey || document.hidden) return;
    const pad = panel.current?.querySelector(".island-dice__pad");
    const rect = pad?.getBoundingClientRect();
    const dockTop = document.querySelector(".dock-actions")?.getClientRects().length
      ? document.querySelector(".table-dock")?.getBoundingClientRect().top : undefined;
    const bottom = dockTop && dockTop > 0 ? dockTop : window.innerHeight;
    if (rect && rect.height > 0 && Math.min(rect.bottom, bottom) - Math.max(rect.top, 0) >= rect.height * .8) return;
    setPhase(reducedMotion ? "landed" : "rolling");
    const duration = reducedMotion ? 0 : DICE_ROLL_MS;
    const landing = window.setTimeout(() => setPhase("landed"), duration);
    const dismiss = window.setTimeout(() => setPhase(null), duration + 950);
    const stop = () => {
      window.clearTimeout(landing);
      window.clearTimeout(dismiss);
    };
    const hide = () => {
      if (document.hidden) { stop(); setPhase(null); }
    };
    document.addEventListener("visibilitychange", hide);
    return () => { stop(); document.removeEventListener("visibilitychange", hide); };
  }, [id, syncKey, reducedMotion, panel]);

  if (!phase || !roll) return null;
  const [left, right] = roll.dice;
  return createPortal(<div key={id} className="table-throw" data-phase-dice={phase} aria-hidden="true"
    style={{ "--throw-time": `${DICE_ROLL_MS}ms` } as CSSProperties}>
    <div className="throw-tray"><Die value={left} /><Die value={right} /></div>
    <span className="throw-result">{phase === "landed" ? `${left} + ${right} = ${left + right}` : "投骰中"}</span>
  </div>, document.body);
}
