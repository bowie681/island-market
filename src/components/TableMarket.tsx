import { useState, type ReactNode } from "react";
import {
  canPay, countCards, emptyCounts, islandResourceLimit, RESOURCE_LABEL, RESOURCES, SEAT_STYLES,
} from "../shared/model";
import type { Bundle, Counts, MarketOffer, PlayerView, PublicSeat, Resource, TableOffer } from "../shared/model";
import type { Action } from "../shared/protocol";
import "./TableMarket.css";

interface Controls {
  view: PlayerView;
  locked: boolean;
  send: (action: Action) => void;
}

export function ResourceImage({ resource }: { resource: Resource }) {
  return <img src={`/assets/island/svg/resources/${resource}.svg`} alt="" aria-hidden="true" />;
}

export function SeatName({ seat }: { seat: PublicSeat }) {
  const style = SEAT_STYLES[seat.id];
  return <span className="seat-name"><span style={{ color: style.color }} aria-hidden="true">{style.symbol}</span> {seat.name}</span>;
}

function ResourcePicker({ side, counts, max, blocked, onChange, locked }: {
  side: "give" | "want"; counts: Counts; max: Counts | number; blocked: Counts;
  onChange: (counts: Counts) => void; locked: boolean;
}) {
  const label = side === "give" ? "给出" : "索取";
  return <fieldset className="market-picker">
    <legend>{side === "give" ? "我给出" : "我想要"}</legend>
    <div className="market-tokens">
      {RESOURCES.map(resource => {
        const limit = typeof max === "number" ? max : max[resource];
        const amount = counts[resource];
        return <button type="button" key={resource} className="market-token" data-selected={amount > 0}
          aria-label={`增加${label}${RESOURCE_LABEL[resource]}`} disabled={locked || blocked[resource] > 0 || amount >= limit}
          onClick={() => onChange({ ...counts, [resource]: amount + 1 })}>
          <ResourceImage resource={resource} /><span>{RESOURCE_LABEL[resource]}</span>
        </button>;
      })}
    </div>
    <div className="market-quantities">
      {RESOURCES.filter(resource => counts[resource] > 0).map(resource => {
        const limit = typeof max === "number" ? max : max[resource];
        const id = `market-${side}-${resource}`;
        const name = RESOURCE_LABEL[resource];
        const amount = counts[resource];
        return <div className="market-quantity" key={resource}>
          <label htmlFor={id}>{name}</label>
          <button type="button" aria-label={`减少${label}${name}`} disabled={locked}
            onClick={() => onChange({ ...counts, [resource]: amount - 1 })}>−</button>
          <input id={id} type="number" inputMode="numeric" aria-label={`${label}${name}数量`}
            min={0} max={limit} value={amount} disabled={locked}
            onChange={e => onChange({ ...counts, [resource]: Math.max(0, Math.min(limit, Math.trunc(Number(e.target.value) || 0))) })} />
          <button type="button" aria-label={`再${label}一张${name}`} disabled={locked || blocked[resource] > 0 || amount >= limit}
            onClick={() => onChange({ ...counts, [resource]: amount + 1 })}>+</button>
        </div>;
      })}
    </div>
  </fieldset>;
}

function OfferForm({ view, locked, send, offer, close }: Controls & { offer?: MarketOffer; close?: () => void }) {
  const [give, setGive] = useState<Counts>({ ...emptyCounts(), ...offer?.give });
  const [want, setWant] = useState<Counts>({ ...emptyCounts(), ...offer?.want });
  const changed = !offer || RESOURCES.some(resource =>
    give[resource] !== (offer.give[resource] ?? 0) || want[resource] !== (offer.want[resource] ?? 0));
  const canPost = changed && countCards(give) > 0 && countCards(want) > 0 && canPay(view.you.hand, give);
  return <form className="market-form" aria-label={offer ? "修改报价" : "向全桌报价"} onSubmit={event => {
    event.preventDefault();
    if (locked || !canPost) return;
    send({ type: "offer-trade", give, want, ...(offer && { replace: { offerId: offer.id, revision: offer.revision } }) });
  }}>
    <p>点资源可加一张。{offer ? "修改后，其他玩家需要重新应约。" : "有人应约后，由你确认成交。"}</p>
    <ResourcePicker side="give" counts={give} max={view.you.hand} blocked={want} onChange={setGive} locked={locked} />
    <ResourcePicker side="want" counts={want} max={islandResourceLimit(view.rulesId)} blocked={give} onChange={setWant} locked={locked} />
    <div className="market-form-actions">
      <button type="submit" className="primary" disabled={locked || !canPost}>{offer ? "更新全桌报价" : "向全桌报价"}</button>
      {close && <button type="button" className="secondary" onClick={close}>取消修改</button>}
    </div>
  </form>;
}

function Terms({ bundle }: { bundle: Bundle }) {
  return <>{RESOURCES.filter(resource => bundle[resource]).map(resource => <span className="market-term" key={resource}>
    <ResourceImage resource={resource} />{RESOURCE_LABEL[resource]}<b>×{bundle[resource]}</b>
  </span>)}</>;
}

export function QuoteSummary({ offer, seats, children }: { offer: TableOffer; seats: PublicSeat[]; children?: ReactNode }) {
  const seller = seats.find(seat => seat.id === offer.from)!;
  return <section className="quote-summary" aria-label="当前全桌报价" aria-live="polite" aria-atomic="true">
    <div className="quote-seller"><SeatName seat={seller} /> 报价</div>
    <dl><div><dt>给出</dt><dd><Terms bundle={offer.give} /></dd></div>
      <div><dt>想换</dt><dd><Terms bundle={offer.want} /></dd></div></dl>
    {children}
  </section>;
}

export function QuoteReply({ offer, view, locked, send, compact = false }: Controls & { offer: MarketOffer; compact?: boolean }) {
  const response = offer.responses[view.you.seatId];
  const canAfford = canPay(view.you.hand, offer.want);
  const respond = (choice: "accept" | "decline" | "pending") =>
    send({ type: "respond-trade", offerId: offer.id, revision: offer.revision, response: choice });
  const status = response === "accept" ? "已应约，等待对方确认成交" : response === "decline" ? "你已选择暂不交换" :
    !canAfford ? "你的手牌不足以应约" : compact ? "" : "应约后，由发起人确认成交";
  return <>
    {status && <p className="market-status" role="status">{status}</p>}
    <div className="market-form-actions">
      {response !== "accept" && <button className="primary" type="button" disabled={locked || !canAfford}
        onClick={() => respond("accept")}>{compact ? "愿意交换" : "我愿意交换"}</button>}
      {response ? <button className="secondary" type="button" disabled={locked}
        onClick={() => respond("pending")}>{response === "accept" ? "撤回应约" : "再考虑一下"}</button> :
        <button className="secondary" type="button" disabled={locked} onClick={() => respond("decline")}>暂不交换</button>}
    </div>
  </>;
}

function Listing({ offer, view, locked, send }: Controls & { offer: MarketOffer }) {
  const [editing, setEditing] = useState<number | null>(null);
  const me = view.you.seatId;
  const mine = offer.from === me;
  const canAfford = canPay(view.you.hand, offer.give);
  const willing = view.seats.filter(seat => offer.responses[seat.id] === "accept");
  const declined = view.seats.filter(seat => offer.responses[seat.id] === "decline");
  const awaiting = view.seats.filter(seat => seat.id !== offer.from && !offer.responses[seat.id]);
  return <section id="table-market" className="table-market private-panel" aria-label="全桌集市" data-offer-id={offer.id} data-revision={offer.revision}>
    <header className="market-header"><h2>全桌集市</h2><span>{mine ? "我的报价" : <><SeatName seat={view.seats[offer.from]} /> 的报价</>}</span></header>
    <dl className="market-terms"><div><dt>你给出</dt><dd><Terms bundle={mine ? offer.give : offer.want} /></dd></div>
      <div><dt>你得到</dt><dd><Terms bundle={mine ? offer.want : offer.give} /></dd></div></dl>
    {mine ? <>
      <p className="market-status" role="status">{willing.length ? `${willing.length} 人应约，选择一位成交` : declined.length === view.seats.length - 1 ? "全桌暂不交换，可修改报价" : "等待其他玩家应约"}</p>
      <div className="market-partners">{willing.map(seat => <button className="primary" type="button" key={seat.id} disabled={locked || !canAfford}
        aria-label={`确认与${seat.name}成交`} onClick={() => send({ type: "confirm-trade", offerId: offer.id, revision: offer.revision, partnerSeatId: seat.id })}>
        <SeatName seat={seat} /><span>确认成交</span>
      </button>)}</div>
      <dl className="market-replies">
        {awaiting.length > 0 && <div><dt>待回应</dt><dd>{awaiting.map(seat => <SeatName key={seat.id} seat={seat} />)}</dd></div>}
        {declined.length > 0 && <div><dt>暂不交换</dt><dd>{declined.map(seat => <SeatName key={seat.id} seat={seat} />)}</dd></div>}
      </dl>
      {!canAfford && <p className="market-note">手牌已变化，请调整给出的资源。</p>}
      {editing === offer.revision ? <OfferForm key={offer.revision} view={view} send={send} locked={locked} offer={offer} close={() => setEditing(null)} /> :
        <div className="market-form-actions"><button className="secondary" type="button" disabled={locked} onClick={() => setEditing(offer.revision)}>修改报价</button>
          <button className="text-button" type="button" disabled={locked} onClick={() =>
            send({ type: "respond-trade", offerId: offer.id, revision: offer.revision, response: "cancel" })}>撤回报价</button></div>}
    </> : <QuoteReply offer={offer} view={view} locked={locked} send={send} />}
  </section>;
}

export function TableMarket({ expanded, ...props }: Controls & { expanded: boolean }) {
  const { view } = props;
  const offer = view.you.marketOffer;
  if (offer) return <Listing key={offer.id} {...props} offer={offer} />;
  if (!view.you.actions.canTrade) return null;
  return <details open={expanded || undefined} className="table-market private-panel" id="table-market">
    <summary className="market-header" tabIndex={expanded ? -1 : undefined}
      onClick={expanded ? event => event.preventDefault() : undefined}>
      <h2>全桌集市</h2><span>发起报价</span>
    </summary>
    <OfferForm {...props} />
  </details>;
}
