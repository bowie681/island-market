import { useState } from "react";
import type { FormEvent } from "react";
import {
  canPay, COSTS, countCards, DEVELOPMENT_LABEL, emptyCounts, islandResourceLimit, RESOURCE_LABEL, RESOURCES, SEAT_STYLES,
} from "../shared/model";
import type { Bundle, Counts, DevelopmentCard, DevelopmentKind, PlayerView, PublicSeat, Resource, SeatId, TradeOffer } from "../shared/model";
import type { Action } from "../shared/protocol";

const ASSETS = "/assets/island/svg";
const DEVELOPMENT_ICON: Record<DevelopmentKind, string> = {
  knight: "knight", "victory-point": "victory_point", "road-building": "road_building",
  "year-of-plenty": "harvest", monopoly: "monopoly",
};
const DEVELOPMENT_RULE: Record<DevelopmentKind, string> = {
  knight: "移动盗贼并随机抽取相邻玩家的一张资源。",
  "victory-point": "计入自己的暗分，达到获胜条件时结算。",
  "road-building": "免费铺设最多两条合法道路。",
  "year-of-plenty": "从银行领取两张资源，可以选同种。",
  monopoly: "选一种资源，其他玩家交出该资源的全部手牌。",
};

export type BuildMode = "road" | "settlement" | "city";
interface Controls {
  view: PlayerView;
  locked: boolean;
  send: (action: Action) => void;
}

export function ResourceImage({ resource }: { resource: Resource }) {
  return <img src={`${ASSETS}/resources/${resource}.svg`} alt="" aria-hidden="true" />;
}

export function BundleDisplay({ bundle }: { bundle: Bundle }) {
  const values = RESOURCES.filter((resource) => (bundle[resource] ?? 0) > 0);
  return <span className="bundle" aria-label={values.map((resource) => `${RESOURCE_LABEL[resource]} ${bundle[resource]}`).join("、")}>
    {values.map((resource) => <span key={resource} className="bundle-amount" title={RESOURCE_LABEL[resource]}>
      <ResourceImage resource={resource} /><span>{bundle[resource]}</span>
    </span>)}
  </span>;
}

export function PrivateHand({ view }: Pick<Controls, "view">) {
  const { hand, hiddenPoints, lastTheft } = view.you;
  const name = (id: SeatId) => view.seats.find((seat) => seat.id === id)?.name ?? "玩家";
  return <section className="private-hand private-panel" aria-label="我的资源">
    <div className="section-heading">
      <h2>我的手牌</h2>
      <span>{countCards(hand)} 张资源{hiddenPoints > 0 && <strong className="hidden-score">暗分 +{hiddenPoints}</strong>}</span>
    </div>
    <div className="hand-cards">
      {RESOURCES.map((resource) => <div key={resource} className={`hand-card hand-card--${resource}`} data-resource={resource} data-count={hand[resource]}>
        <ResourceImage resource={resource} /><strong>{hand[resource]}</strong><span>{RESOURCE_LABEL[resource]}</span>
      </div>)}
    </div>
    {lastTheft && <p className="private-note">
      {lastTheft.to === view.you.seatId
        ? `你从${name(lastTheft.from)}抽到 1 张${RESOURCE_LABEL[lastTheft.resource]}。`
        : `${name(lastTheft.to)}从你这里抽走 1 张${RESOURCE_LABEL[lastTheft.resource]}。`}
    </p>}
  </section>;
}

function QuantityEditor({ value, onChange, max, prefix, locked }: {
  value: Counts;
  onChange: (value: Counts) => void;
  max: Counts | number;
  prefix: string;
  locked: boolean;
}) {
  return <div className="quantity-list">
    {RESOURCES.map((resource) => {
      const label = RESOURCE_LABEL[resource];
      const limit = typeof max === "number" ? max : max[resource];
      function change(next: number) {
        onChange({ ...value, [resource]: Math.max(0, Math.min(limit, next)) });
      }
      return <div className="quantity-row" key={resource}>
        <span><ResourceImage resource={resource} />{label}</span>
        <div className="stepper">
          <button type="button" disabled={locked || value[resource] <= 0} onClick={() => change(value[resource] - 1)}
            aria-label={`减少${prefix}${label}`}>−</button>
          <input type="number" inputMode="numeric" aria-label={`${prefix}${label}数量`}
            min={0} max={limit} value={value[resource]} disabled={locked}
            onChange={(event) => change(Math.trunc(Number(event.target.value) || 0))} />
          <button type="button" disabled={locked || value[resource] >= limit} onClick={() => change(value[resource] + 1)}
            aria-label={`增加${prefix}${label}`}>+</button>
        </div>
      </div>;
    })}
  </div>;
}

function DiscardForm({ view, locked, send }: Controls) {
  const request = view.you.actions.discard!;
  const [cards, setCards] = useState(emptyCounts);
  const total = countCards(cards);
  return <section className="action-sheet urgent-sheet">
    <div className="section-heading">
      <h2>选择弃牌</h2>
      <span data-testid="discard-count">已选 {total} / {request.count} 张</span>
    </div>
    <p>所有需要弃牌的玩家完成后，再移动盗贼。</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!locked && total === request.count && canPay(view.you.hand, cards)) send({ type: "discard", requestId: request.id, cards });
    }}>
      <QuantityEditor prefix="弃牌" value={cards} onChange={setCards} max={view.you.hand} locked={locked} />
      <button className="primary" type="submit" disabled={locked || total !== request.count || !canPay(view.you.hand, cards)}>确认弃牌</button>
    </form>
  </section>;
}

function ResourceSelect({ value, onChange, label, optional = false, disabled }: {
  value: Resource | "";
  onChange: (value: Resource | "") => void;
  label: string;
  optional?: boolean;
  disabled: boolean;
}) {
  return <label className="field">
    <span>{label}</span>
    <select value={value} onChange={(event) => onChange(event.target.value as Resource | "")} disabled={disabled}>
      <option value="">{optional ? "只领取一张" : "选择资源"}</option>
      {RESOURCES.map((resource) => <option key={resource} value={resource}>{RESOURCE_LABEL[resource]}</option>)}
    </select>
  </label>;
}

function BankForm({ view, locked, send }: Controls) {
  const [give, setGive] = useState<Resource | "">("");
  const [want, setWant] = useState<Resource | "">("");
  const ratio = give ? view.you.actions.bankRates[give] : 4;
  const valid = give && want && give !== want && view.you.hand[give] >= ratio;
  return <form className="action-sheet trade-form" aria-label="银行交易" onSubmit={(event) => {
    event.preventDefault();
    if (!locked && valid) send({ type: "bank-trade", give, want });
  }}>
    <div className="section-heading"><h3>银行与港口</h3><strong className="trade-ratio">{ratio}:1</strong></div>
    <div className="field-grid">
      <ResourceSelect value={give} onChange={setGive} label="交给银行" disabled={locked} />
      <ResourceSelect value={want} onChange={setWant} label="从银行取得" disabled={locked} />
    </div>
    {give && view.you.hand[give] < ratio && <p className="private-note">需 {ratio} 张{RESOURCE_LABEL[give]}，你有 {view.you.hand[give]} 张。</p>}
    <button type="submit" className="primary" disabled={locked || !valid}>确认交换</button>
  </form>;
}

function TradeForm({ view, locked, send, offer }: Controls & { offer?: TradeOffer }) {
  const [target, setTarget] = useState<SeatId | "">(offer?.to ?? "");
  const [give, setGive] = useState<Counts>({ ...emptyCounts(), ...offer?.give });
  const [want, setWant] = useState<Counts>({ ...emptyCounts(), ...offer?.want });
  const limit = islandResourceLimit(view.rulesId);
  const overlap = RESOURCES.some((resource) => give[resource] > 0 && want[resource] > 0);
  const valid = target !== "" && countCards(give) > 0 && countCards(want) > 0 && canPay(view.you.hand, give) && !overlap;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || !valid) return;
    send({
      type: "offer-trade", targetSeatId: target, give, want,
      ...(offer ? { replace: { offerId: offer.id, revision: offer.revision } } : {}),
    });
  }
  return <form className="action-sheet trade-form" aria-label="玩家交易" onSubmit={submit}>
    <h3>{offer ? "修改报价" : "向一位玩家报价"}</h3>
    <label className="field">
      <span>报价对象</span>
      <select disabled={locked || Boolean(offer)} value={target}
        onChange={(event) => setTarget(event.target.value === "" ? "" : Number(event.target.value) as SeatId)}>
        <option value="">选择玩家</option>
        {view.seats.filter(({ id }) => id !== view.you.seatId).map((seat) =>
          <option key={seat.id} value={seat.id}>{SEAT_STYLES[seat.id].symbol} {seat.name}</option>)}
      </select>
    </label>
    <div className="offer-editors">
      <fieldset><legend>我给</legend><QuantityEditor prefix="给出" value={give} onChange={setGive} max={view.you.hand} locked={locked} /></fieldset>
      <fieldset><legend>我想要</legend><QuantityEditor prefix="索取" value={want} onChange={setWant} max={limit} locked={locked} /></fieldset>
    </div>
    {overlap && <p className="private-note">同一种资源只能填在报价的一边。</p>}
    <button type="submit" className="primary" disabled={locked || !valid}>{offer ? "保存报价" : "发送报价"}</button>
  </form>;
}

function SeatName({ seat }: { seat: PublicSeat }) {
  const style = SEAT_STYLES[seat.id];
  return <span className="seat-name"><span style={{ color: style.color }} aria-hidden="true">{style.symbol}</span> {seat.name}</span>;
}

function Offers({ view, locked, send, revise }: Controls & { revise: (id: string) => void }) {
  const offers = view.you.offers;
  if (!offers.length) return null;
  return <section className="private-panel offers" aria-label="定向报价">
    <div className="section-heading"><h2>定向报价</h2><span>{offers.length} 份</span></div>
    {offers.map((offer) => {
      const mine = offer.from === view.you.seatId;
      const other = view.seats.find((seat) => seat.id === (mine ? offer.to : offer.from))!;
      const respond = (response: "accept" | "decline" | "cancel") =>
        send({ type: "respond-trade", offerId: offer.id, revision: offer.revision, response });
      return <article className="offer" key={offer.id} data-offer-id={offer.id} data-revision={offer.revision}>
        <p>{mine ? "发给" : "收到报价自"} <SeatName seat={other} /></p>
        <dl className="offer-bundles">
          <div><dt>你给</dt><dd><BundleDisplay bundle={mine ? offer.give : offer.want} /></dd></div>
          <div><dt>你得到</dt><dd><BundleDisplay bundle={mine ? offer.want : offer.give} /></dd></div>
        </dl>
        <div className="inline-actions">
          {mine ? <>
            <button type="button" className="secondary" disabled={locked || !view.you.actions.canTrade} onClick={() => revise(offer.id)}>修改报价</button>
            <button type="button" className="secondary" disabled={locked} onClick={() => respond("cancel")}>撤回报价</button>
          </> : <>
            <button type="button" className="primary" disabled={locked || !canPay(view.you.hand, offer.want)} onClick={() => respond("accept")}>接受报价</button>
            <button type="button" className="secondary" disabled={locked} onClick={() => respond("decline")}>拒绝报价</button>
          </>}
        </div>
        {!mine && !canPay(view.you.hand, offer.want) && <p className="private-note">你的手牌目前不足以接受这份报价。</p>}
      </article>;
    })}
  </section>;
}

function CardForm({ card, locked, send }: { card: DevelopmentCard; locked: boolean; send: Controls["send"] }) {
  const [first, setFirst] = useState<Resource | "">("");
  const [second, setSecond] = useState<Resource | "">("");
  const monopoly = card.kind === "monopoly";
  return <form className="card-form" onSubmit={(event) => {
    event.preventDefault();
    if (!first || locked) return;
    send(monopoly
      ? { type: "play-development", cardId: card.id, resource: first }
      : { type: "play-development", cardId: card.id, resources: second ? [first, second] : [first] });
  }}>
    <div className="field-grid">
      <ResourceSelect value={first} onChange={setFirst} label={monopoly ? "指定资源" : "第一张资源"} disabled={locked} />
      {!monopoly && <ResourceSelect value={second} onChange={setSecond} label="第二张资源" optional disabled={locked} />}
    </div>
    <button type="submit" className="primary" disabled={locked || !first}>确认{DEVELOPMENT_LABEL[card.kind]}</button>
  </form>;
}

function DevelopmentCards({ view, locked, send }: Controls) {
  const [select, setSelect] = useState<string | null>(null);
  const { development, actions } = view.you;
  const playable = new Set(actions.playCardIds);
  return <details className="private-panel development-cards" open={development.length > 0 ? true : undefined}>
    <summary><strong>发展卡</strong><span>{development.length} 张</span></summary>
    {development.length === 0 ? <p className="private-note">买到的发展卡会出现在这里。</p> :
      development.map((card) => {
        const special = card.kind === "monopoly" || card.kind === "year-of-plenty";
        const canPlay = playable.has(card.id);
        return <article key={card.id} className="development-card" data-card-kind={card.kind}>
          <div className="development-card-row">
            <img src={`${ASSETS}/development/${DEVELOPMENT_ICON[card.kind]}.svg`} alt="" />
            <div><h3>{DEVELOPMENT_LABEL[card.kind]}</h3><p>{DEVELOPMENT_RULE[card.kind]}</p></div>
            {card.kind === "victory-point" ? <span className="card-flag">+1 暗分</span> :
              <button className="secondary" type="button" disabled={locked || !canPlay}
                aria-label={`打出${DEVELOPMENT_LABEL[card.kind]}`}
                onClick={() => special ? setSelect(select === card.id ? null : card.id) : send({ type: "play-development", cardId: card.id })}>
                {canPlay ? (select === card.id ? "收起" : "打出") : card.boughtTurn === view.turn ? "本回合购入" : "暂不可用"}
              </button>}
          </div>
          {select === card.id && special && canPlay && <CardForm card={card} locked={locked} send={send} />}
        </article>;
      })}
  </details>;
}

function BuildActions({ view, locked, send, mode, choose }: Controls & { mode: BuildMode | null; choose: (mode: BuildMode | null) => void }) {
  const actions = view.you.actions;
  const options = [
    { id: "road", name: "建路", asset: "road", legal: actions.roads },
    { id: "settlement", name: "建村", asset: "village", legal: actions.settlements },
    { id: "city", name: "升级城市", asset: "city", legal: actions.cities },
  ] as const;
  return <div className="build-actions">
    {options.map((option) => <div className="build-action" key={option.id}>
      <button type="button" className="secondary" aria-pressed={mode === option.id}
        disabled={locked || !option.legal.length || !canPay(view.you.hand, COSTS[option.id])}
        onClick={() => choose(mode === option.id ? null : option.id)}>
        <img src={`${ASSETS}/board/${option.asset}.svg`} alt="" />{option.name}
      </button>
      <BundleDisplay bundle={COSTS[option.id]} />
    </div>)}
    <div className="build-action">
      <button className="secondary" type="button" disabled={locked || !actions.canBuyDevelopment || !canPay(view.you.hand, COSTS.development)}
        onClick={() => send({ type: "buy-development" })}>
        <img src={`${ASSETS}/development/card_back.svg`} alt="" />买发展卡
      </button>
      <BundleDisplay bundle={COSTS.development} />
    </div>
  </div>;
}

export function PlayerActions({ view, locked, send, mode, choose }: Controls & { mode: BuildMode | null; choose: (mode: BuildMode | null) => void }) {
  const [trade, setTrade] = useState<"bank" | "player" | null>(null);
  const [revising, setRevising] = useState<string | null>(null);
  const { actions } = view.you;
  const revisionOffer = view.you.offers.find(({ id }) => id === revising);
  const [openedRevision, setOpenedRevision] = useState<number | null>(null);
  const isRevising = revisionOffer && revisionOffer.revision === openedRevision;
  const regular = view.phase === "action" && view.actor === view.you.seatId;
  const partner = view.turnRole === "partner";
  const actionHeading = view.seatCount === 4 ? "回合操作" : partner ? "配对行动" : "主行动";
  const endLabel = view.seatCount === 4 ? "结束回合" : partner ? "结束配对行动" : "结束主行动";
  return <>
    {actions.discard && <DiscardForm key={actions.discard.id} view={view} locked={locked} send={send} />}
    {actions.victims.length > 0 && <section className="action-sheet urgent-sheet">
      <h2>选择一位玩家抽牌</h2>
      <div className="inline-actions">
        {actions.victims.map((id) => {
          const target = view.seats.find((seat) => seat.id === id)!;
          return <button type="button" className="secondary" key={id} data-steal-seat-id={id} disabled={locked}
            onClick={() => send({ type: "steal", targetSeatId: id })}>从 <SeatName seat={target} /> 抽一张</button>;
        })}
      </div>
    </section>}
    <PrivateHand view={view} />
    {view.you.tradeReply && <p role="status" className="private-note">
      {view.seats[view.you.tradeReply.seatId].name}{view.you.tradeReply.accepted ? "已接受报价" : "已拒绝报价"}
    </p>}
    <Offers view={view} locked={locked} send={send} revise={(id) => {
      setRevising(id);
      setOpenedRevision(view.you.offers.find((offer) => offer.id === id)?.revision ?? null);
      setTrade("player");
    }} />
    {regular && <section className="private-panel turn-actions">
      <div className="section-heading"><h2>{actionHeading}</h2><button type="button" className="secondary"
        disabled={locked || !actions.canEnd} onClick={() => send({ type: "end-turn" })}>{endLabel}</button></div>
      <BuildActions view={view} locked={locked} send={send} mode={mode} choose={choose} />
      <div className="inline-actions trade-tabs">
        <button type="button" className="secondary" aria-pressed={trade === "bank"} disabled={locked || !actions.canBankTrade}
          onClick={() => { setTrade(trade === "bank" ? null : "bank"); setRevising(null); }}>银行交易</button>
        <button type="button" className="secondary" aria-pressed={trade === "player"} disabled={locked || !actions.canTrade}
          onClick={() => { setTrade(trade === "player" ? null : "player"); setRevising(null); }}>玩家交易</button>
      </div>
      {partner && <p className="private-note">配对行动可与银行或港口交换。玩家报价由主行动者发起。</p>}
      {trade === "bank" && <BankForm view={view} locked={locked || !actions.canBankTrade} send={send} />}
      {trade === "player" && <TradeForm key={isRevising ? revisionOffer.id : "new"}
        view={view} locked={locked || !actions.canTrade} send={send} offer={isRevising ? revisionOffer : undefined} />}
    </section>}
    {actions.canSkipRoads && <section className="action-sheet" aria-label="免费铺路">
      <p>还有 {view.freeRoadsRemaining} 条免费道路可铺。</p>
      <button type="button" className="secondary" disabled={locked} onClick={() => send({ type: "skip-free-roads" })}>结束铺路</button>
    </section>}
    {view.phase !== "finished" && <DevelopmentCards view={view} locked={locked} send={send} />}
  </>;
}
