export function DiceHeading({ total, rolling = false }: { total?: number; rolling?: boolean }) {
  return <div className="dice-heading">
    <h2>骰子</h2>
    <div data-testid="roll-total" className="dice-total">
      {total === undefined ? <span>{rolling ? "滚动中" : "未投"}</span> : <><strong>{total}</strong><span>点</span></>}
    </div>
  </div>;
}
