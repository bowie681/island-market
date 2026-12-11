import { Component, lazy, Suspense } from "react";
import type { ComponentType, ReactNode } from "react";
import type { Roll } from "../shared/model";

interface DiceProps {
  roll: Roll | null;
  canRoll: boolean;
  onRoll: () => void;
  reducedMotion?: boolean;
  disabled?: boolean;
  syncKey: number;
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

function SimpleDice({ roll, canRoll, onRoll, disabled }: DiceProps) {
  return <div className="simple-dice">
    <div className="dice-faces" aria-label={roll ? `骰点 ${roll.dice[0]} 和 ${roll.dice[1]}` : "尚未投骰"}>
      {roll ? roll.dice.map((number, index) => <img key={index} alt={String(number)}
        src={`/assets/island/svg/board/dice_${number}.svg`} />) : <span>等待投骰</span>}
    </div>
    {canRoll && <button className="primary" type="button" disabled={disabled} onClick={onRoll}>投骰</button>}
  </div>;
}

export function DicePanel(props: DiceProps) {
  const fallback = <SimpleDice {...props} />;
  return <section className="dice-panel" data-testid="dice-control" aria-label="骰子">
    <div className="dice-heading">
      <h2>骰子</h2>
      <div data-testid="roll-total" className="dice-total" aria-live="polite">
        {props.roll ? <><strong>{props.roll.dice[0] + props.roll.dice[1]}</strong><span>点</span></> : <span>未投</span>}
      </div>
    </div>
    {Dice ? <DiceBoundary fallback={fallback}><Suspense fallback={fallback}><Dice {...props} /></Suspense></DiceBoundary> : fallback}
  </section>;
}
