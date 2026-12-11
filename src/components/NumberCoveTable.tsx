import { useState } from "react";
import { useRoomCountdown } from "../client/useRoom";
import type { ActiveRoom } from "../client/useRoom";
import { SEAT_STYLES } from "../shared/model";
import { NUMBER_COVE_MAX, NUMBER_COVE_MIN, NUMBER_COVE_ROUNDS } from "../shared/numberCove";
import type { NumberCoveView } from "../shared/numberCove";
import "./NumberCoveTable.css";

const numbers = Array.from({ length: NUMBER_COVE_MAX - NUMBER_COVE_MIN + 1 }, (_, index) => index + NUMBER_COVE_MIN);
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });

function RoundHeader({ room, view, locked }: { room: ActiveRoom; view: NumberCoveView; locked: boolean }) {
  const remaining = useRoomCountdown(view, room.clockOffset);
  const actions = view.viewer === "player" ? view.you.actions : null;
  const paused = view.pausedRemainingMs !== null;
  const winners = view.seats.filter(({ id }) => view.winnerSeatIds.includes(id));
  const canManageClock = actions?.canPause || actions?.canResume;
  const submitted = view.seats.filter((seat) => seat.submitted).length;

  return <header className="cove-header">
    <div>
      <h1 lang="en">Number Cove</h1>
      {view.phase === "lobby" && <p>等待开桌　{view.seats.length} / {view.seatCount} 人入座</p>}
      {view.phase === "collecting" && <p role="status">第 {view.round} / {NUMBER_COVE_ROUNDS} 轮　{submitted} / {view.seatCount} 人已提交</p>}
      {view.phase === "finished" && <p className="cove-winners" role="status">
        {winners.map(({ name }) => name).join("、")}{winners.length > 1 ? "并列获胜" : "获胜"}，{winners[0]?.score} 分
      </p>}
    </div>
    {remaining !== null && <div className="cove-clock">
      <strong data-testid="cove-countdown">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</strong>
      <span>{paused ? "对局暂停" : remaining === 0 ? "超时仍可提交" : "本轮计时"}</span>
    </div>}
    {canManageClock && <button type="button" className="secondary" disabled={locked}
      onClick={() => room.sendAction({ type: paused ? "resume" : "pause" })}>
      {paused ? "继续对局" : "暂停对局"}
    </button>}
  </header>;
}

function Seats({ view }: { view: NumberCoveView }) {
  return <aside className="cove-seats" aria-labelledby="cove-seats-heading">
    <h2 id="cove-seats-heading">席位与得分</h2>
    <ol>{Array.from({ length: view.seatCount }, (_, index) => {
      const seat = view.seats[index];
      const style = SEAT_STYLES[index];
      const mine = view.viewer === "player" && view.you.seatId === index;
      return <li key={index} data-empty={!seat}>
        <span className="cove-seat-symbol" style={{ color: style.color }} aria-hidden="true">{style.symbol}</span>
        <span className="cove-seat-name">{seat?.name ?? "待入座"}{mine && <small>你</small>}</span>
        {seat && view.phase === "collecting" && <span className="cove-seat-status" data-submitted={seat.submitted}>
          {seat.submitted ? "已提交" : "待提交"}
        </span>}
        {seat && <strong>{seat.score} 分</strong>}
      </li>;
    })}</ol>
  </aside>;
}

function NumberPicker({ room, locked, paused }: { room: ActiveRoom; locked: boolean; paused: boolean }) {
  const [selection, choose] = useState<number | null>(null);
  return <section className="cove-pick" aria-labelledby="cove-pick-heading">
    <h2 id="cove-pick-heading">选一个数字</h2>
    <p>{paused ? "等待房主继续对局。" : "全桌提交后一起揭晓，最接近平均数的玩家各得 1 分。"}</p>
    <div className="cove-number-grid" role="group" aria-label="选择 0 至 10">
      {numbers.map((number) => <button type="button" key={number} className="cove-number" aria-pressed={number === selection}
        disabled={locked || paused} onClick={() => choose(number)}>{number}</button>)}
    </div>
    <button type="button" className="primary" disabled={selection === null || locked || paused}
      onClick={() => { if (selection !== null) room.sendAction({ type: "submit-number", value: selection }); }}>
      {selection === null ? "确认提交" : `提交 ${selection}`}
    </button>
  </section>;
}

function RoundPlay({ room, view, locked }: { room: ActiveRoom; view: NumberCoveView; locked: boolean }) {
  if (view.phase === "lobby") return <section className="cove-pick" aria-labelledby="cove-lobby-heading">
    <h2 id="cove-lobby-heading">怎么玩</h2>
    <p>每轮私下选择一个 0 至 10 的整数。全员提交后，最接近全桌平均数的人各得 1 分。三轮后总分最高者获胜，可并列。</p>
    {view.viewer === "player" && view.you.host && <button type="button" className="primary"
      disabled={locked || !view.you.actions.canStart} onClick={() => room.sendAction({ type: "start" })}>开始游戏</button>}
  </section>;
  if (view.phase !== "collecting") return null;
  if (view.viewer === "public") return <section className="cove-pick" aria-label="本轮进度">
    <h2>等待揭晓</h2><p>每位玩家都提交后，公共屏会显示全桌的数字和本轮得分。</p>
  </section>;
  if (view.you.submittedNumber !== null) return <section className="cove-pick" aria-label="我的提交">
    <h2>已提交 <strong className="cove-submitted-value">{view.you.submittedNumber}</strong></h2>
    <p>等其他玩家提交后一起揭晓。</p>
  </section>;
  return <NumberPicker key={`${view.gameId}:${view.phaseId}`} room={room} locked={locked || !view.you.actions.canSubmit}
    paused={view.pausedRemainingMs !== null} />;
}

function Results({ view }: { view: NumberCoveView }) {
  if (!view.rounds.length) return null;
  return <section className="cove-results" aria-labelledby="cove-results-heading">
    <h2 id="cove-results-heading">每轮结果</h2>
    {[...view.rounds].reverse().map(({ round, average, picks, closestSeatIds }) => <article key={round} className="cove-result">
      <h3>第 {round} 轮 <span>平均数 <strong>{decimal.format(average)}</strong></span></h3>
      <ul>{picks.map(({ seatId, value }) => {
        const style = SEAT_STYLES[seatId];
        const name = view.seats.find(({ id }) => id === seatId)?.name;
        const scored = closestSeatIds.includes(seatId);
        return <li key={seatId} data-scored={scored}>
          <span className="cove-seat-symbol" style={{ color: style.color }} aria-hidden="true">{style.symbol}</span>
          <span>{name}</span><strong>{value}</strong>{scored && <span className="cove-point">+1 分</span>}
        </li>;
      })}</ul>
    </article>)}
  </section>;
}

export default function NumberCoveTable({ room }: { room: ActiveRoom }) {
  const view = room.view;
  if (view?.gameKind !== "number-cove") return null;
  const locked = room.connection !== "ready" || !room.control.write || room.pending;
  return <section className="cove-table" aria-label="Number Cove 牌桌" data-testid="number-cove-table">
    <RoundHeader room={room} view={view} locked={locked} />
    <div className="cove-body">
      <div className="cove-main">
        <RoundPlay room={room} view={view} locked={locked} />
        <Results view={view} />
      </div>
      <Seats view={view} />
    </div>
  </section>;
}
