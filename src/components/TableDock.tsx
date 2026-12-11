import { useLayoutEffect, useRef, useState } from "react";
import { RESOURCE_LABEL, RESOURCES } from "../shared/model";
import { QuoteReply, QuoteSummary, ResourceImage } from "./TableMarket";
import type { Action } from "../shared/protocol";
import type { PlayerView } from "../shared/model";

const sheetNames = {
  dice: "骰盘", hand: "我的手牌", market: "全桌集市", actions: "回合操作", obligation: "待处理操作", roster: "公开比分", positions: "可选位置",
};
type Sheet = keyof typeof sheetNames;
type SelectSheet = (sheet: Sheet | null) => void;

export function useTableSheet(view: PlayerView | null, canPick: boolean) {
  const [sheet, select] = useState<Sheet | null>(null);
  const { actions, marketOffer, offers } = view?.you ?? {};
  const required = Boolean(actions?.discard || actions?.victims.length);
  const regular = view?.phase === "action" && view.actor === view.you.seatId;
  const market = Boolean(actions?.canTrade || marketOffer || offers?.length);
  const body = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const phone = matchMedia("(max-width: 760px)");
    const resize = () => select(null);
    phone.addEventListener("change", resize);
    return () => phone.removeEventListener("change", resize);
  }, []);

  useLayoutEffect(() => {
    if (required && matchMedia("(max-width: 760px)").matches) select("obligation");
  }, [required]);

  useLayoutEffect(() => {
    select(current => current === "positions" ? null : current);
  }, [view?.phaseId]);

  useLayoutEffect(() => {
    if (view?.phase === "finished") select(null);
    if (view?.phase === "robber" || view?.phase === "free-roads") {
      select(current => current === "hand" ? null : current);
    }
  }, [view?.phase]);

  useLayoutEffect(() => {
    if ((sheet === "market" && !market) || (sheet === "actions" && !regular && !actions?.canSkipRoads)
      || (sheet === "positions" && !canPick) || (sheet === "obligation" && !required)) select(null);
  }, [sheet, market, regular, required, actions?.canSkipRoads, canPick]);

  useLayoutEffect(() => {
    if (!sheet) return;
    const trigger = document.querySelector<HTMLElement>(".roster-open[aria-expanded=true], .dock-actions [aria-expanded=true]");
    // The dock stays available for switching panels. Keep keyboard focus
    // off the dimmed board, including its many construction targets.
    const behind = document.querySelectorAll<HTMLElement>(
      ".site-header, .table-shell > :not(.table-grid, .turn-banner), .turn-banner > :not(.deadline), .table-board-column",
    );
    behind.forEach(el => { el.inert = true; });
    body.current!.scrollTop = 0;
    close.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") select(null);
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      behind.forEach(el => { el.inert = false; });
      trigger?.focus({ preventScroll: true });
    };
  }, [sheet]);

  return { sheet, select, body, close, label: sheet && sheetNames[sheet] };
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

export function TableDock({ view, sheet, select, locked, send }: {
  view: PlayerView; sheet: Sheet | null; select: SelectSheet; locked: boolean; send: (action: Action) => void;
}) {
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
  let target: Sheet = "roster";
  let label = "查看比分";
  if (actions.discard || actions.victims.length) {
    target = "obligation";
    label = actions.discard ? "选择弃牌" : "选择玩家";
  } else if (actions.canSkipRoads) {
    target = "actions";
    label = "铺路操作";
  } else if (mine && ["setup-road", "setup-settlement", "robber", "free-roads"].includes(view.phase)) {
    target = "positions";
    label = view.phase === "robber" ? "选择地块" : view.phase === "setup-settlement" ? "选择路口" : "选择道路";
  } else if (mine && view.phase === "action") {
    target = "actions";
    label = "回合操作";
  }
  const control = (name: Sheet) => ({
    "aria-controls": "table-sheet",
    "aria-expanded": sheet === name,
    onClick: () => select(name),
  });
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
      <button type="button" aria-pressed={!sheet} onClick={() => select(null)}><Icon name="board" />棋盘</button>
      <button type="button" {...control("dice")}><Icon name="dice" />骰盘</button>
      <button type="button" {...control("hand")}><Icon name="hand" />手牌</button>
      <button type="button" disabled={!marketOffer && !actions.canTrade && !view.you.offers.length} data-offer={Boolean(marketOffer)}
        {...control("market")}><Icon name="market" />{marketLabel}</button>
      {actions.canRoll ? <button className="dock-primary" type="submit" form="table-roll"
        disabled={locked} onClick={() => { if (sheet !== "dice") select(null); }}>掷骰子</button> :
        <button className="dock-primary" type="button" data-target={target}
          disabled={target === "positions" && locked} {...control(target)}>{label}</button>}
    </nav>
  </div>;
}
