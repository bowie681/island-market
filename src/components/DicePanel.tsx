import { TableDiceThrow } from "./TableDiceThrow";
import { DiceHeading } from "./DiceHeading";
import { Component, lazy, Suspense, useEffect, useRef } from "react";
import type { ComponentType, ReactNode } from "react";
import type { Roll } from "../shared/model";

interface DiceProps {
  roll: Roll | null;
  canRoll: boolean;
  onRoll: () => void;
  reducedMotion?: boolean;
  disabled?: boolean;
  syncKey: number;
  onLanded?: (id: string) => void;
}
interface DiceModule {
  default?: ComponentType<DiceProps>;
  IslandDice?: ComponentType<DiceProps>;
}
const models = import.meta.glob<DiceModule>("./IslandDice.tsx");
const loadDice = models["./IslandDice.tsx"];
const Dice = loadDice ? lazy(async () => {
  const module = await loadDice();
  const renderer = module.default ?? module.IslandDice;
  if (!renderer) throw new Error("Dice renderer not exported");
  return { default: renderer };
}) : null;

class DiceBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function SimpleDice({ roll, canRoll, onRoll, disabled, syncKey, onLanded }: DiceProps) {
  const id = roll?.id;
  const previous = useRef({ id, syncKey });
  useEffect(() => {
    const prior = previous.current;
    previous.current = { id, syncKey };
    if (id && id !== prior.id && syncKey === prior.syncKey && !document.hidden) onLanded?.(id);
  }, [id, syncKey, onLanded]);
  return <form id="table-roll" className="simple-dice" onSubmit={event => { event.preventDefault(); if (canRoll && !disabled) onRoll(); }}>
    <div aria-live="polite"><DiceHeading total={roll ? roll.dice[0] + roll.dice[1] : undefined} /></div>
    <div className="dice-faces" aria-label={roll ? `骰点 ${roll.dice[0]} 和 ${roll.dice[1]}` : "尚未投骰"}>
      {roll ? roll.dice.map((number, index) => <img key={index} alt={String(number)}
        src={`/assets/island/svg/board/dice_${number}.svg`} />) : <span>等待投骰</span>}
    </div>
    {canRoll && <button className="primary" type="submit" disabled={disabled}>投骰</button>}
  </form>;
}

export function DicePanel(props: DiceProps) {
  const panel = useRef<HTMLElement>(null);
  const fallback = <SimpleDice {...props} />;
  return <section ref={panel} id="table-dice" className="dice-panel" data-testid="dice-control" aria-label="骰子">
    {Dice ? <DiceBoundary fallback={fallback}><Suspense fallback={fallback}><Dice {...props} /></Suspense></DiceBoundary> : fallback}
    <TableDiceThrow panel={panel} roll={props.roll} syncKey={props.syncKey} reducedMotion={Boolean(props.reducedMotion)} />
  </section>;
}
