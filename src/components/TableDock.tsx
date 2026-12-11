import { useLayoutEffect, useRef } from "react";
import { RESOURCE_LABEL, RESOURCES } from "../shared/model";
import { QuoteReply, QuoteSummary, ResourceImage } from "./TableMarket";
import type { Action } from "../shared/protocol";
import type { PlayerView } from "../shared/model";

function jump(id: string) {
  const section = document.getElementById(id);
  if (!section) return;
  if (section instanceof HTMLDetailsElement) section.open = true;
  section.scrollIntoView({ block: "start" });
  section.tabIndex = -1;
  section.focus({ preventScroll: true });
}

const icons = {
  board: "m12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10",
  dice: "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3 M8 8h.3 M16 8h.3 M12 12h.3 M8 16h.3 M16 16h.3",
  hand: "m4 16-2-9 4-1 M7 15 6 4l5-1 M12 4h9v15h-9z M15 8h3",
  market: "M3 8h17m-4-4 4 4-4 4 M21 16H4m4-4-4 4 4 4",
};
function Icon({ name }: { name: keyof typeof icons }) {
  return <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}

export function TableDock({ view, picking, locked, send }: { view: PlayerView; picking: boolean; locked: boolean; send: (action: Action) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = panel.current!;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--table-dock-height", el.offsetHeight + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => { observer.disconnect(); root.style.removeProperty("--table-dock-height"); };
  }, []);
  const { actions, marketOffer, seatId, hand } = view.you;
  const mine = view.actor === seatId;
  const accepts = marketOffer && Object.values(marketOffer.responses).filter(response => response === "accept").length;
  const marketLabel = !marketOffer ? "集市" : marketOffer.from === seatId
    ? accepts ? `${accepts} 人应约` : "我的报价"
    : marketOffer.responses[seatId] ? "已回应" : "新报价";
  let target = "table-roster";
  let label = "查看比分";
  if (actions.discard || actions.victims.length) {
    target = "table-obligation";
    label = actions.discard ? "选择弃牌" : "选择玩家";
  } else if (picking) {
    target = "table-board";
    label = view.phase === "robber" ? "选择地块" : view.phase.includes("road") ? "选择道路" :
      view.phase === "setup-settlement" ? "选择路口" : "选择位置";
  } else if (marketOffer?.from === seatId && accepts) {
    target = "table-market";
    label = "选择交易方";
  } else if (mine && view.phase === "action") {
    target = "table-actions";
    label = "回合操作";
  }
  return <div ref={panel} className="table-dock">
    {marketOffer && <QuoteSummary offer={marketOffer} seats={view.seats}>
      {marketOffer.from !== seatId && <QuoteReply offer={marketOffer} view={view} locked={locked} send={send} compact />}
    </QuoteSummary>}
    <div className="pocket-hand" aria-label="我的资源速览" role="group">
      <strong>我的资源</strong>
      {RESOURCES.map(resource => <span key={resource} className={`pocket-resource hand-card--${resource}`} title={RESOURCE_LABEL[resource]}>
        <ResourceImage resource={resource} /><span>{RESOURCE_LABEL[resource]}</span><b key={hand[resource]}>{hand[resource]}</b>
      </span>)}
    </div>
    <nav className="dock-actions" aria-label="牌桌快捷操作">
      <button type="button" onClick={() => jump("table-board")}><Icon name="board" />棋盘</button>
      <button type="button" onClick={() => jump("table-dice")}><Icon name="dice" />骰盘</button>
      <button type="button" onClick={() => jump("table-hand")}><Icon name="hand" />手牌</button>
      <button type="button" disabled={!marketOffer && !actions.canTrade} data-offer={Boolean(marketOffer)}
        onClick={() => jump("table-market")}><Icon name="market" />{marketLabel}</button>
      {actions.canRoll ? <button className="dock-primary" type="submit" form="table-roll"
        disabled={locked}>掷骰子</button> :
        <button className="dock-primary" type="button" onClick={() => jump(target)}>{label}</button>}
    </nav>
  </div>;
}
