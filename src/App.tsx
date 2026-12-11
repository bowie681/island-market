import { useEffect, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { inviteUrl, roomApi, roomPath, roomRequest, sessionFor } from "./client/http";
import { useRoom, useRoomCountdown } from "./client/useRoom";
import type { ActiveRoom } from "./client/useRoom";
import { useRememberRoom } from "./client/recentRoom";
import { Home } from "./components/Home";
import { BackgroundMusic } from "./components/BackgroundMusic";
import { useTableFeedback } from "./components/useTableFeedback";
import { QuoteSummary } from "./components/TableMarket";
import { TableDock, useTableSheet } from "./components/TableDock";
import { DicePanel } from "./components/DicePanel";
import { IslandBoard, MapPreview, PositionPicker } from "./components/IslandBoard";
import type { BoardChoices, PickKind } from "./components/IslandBoard";
import NumberCoveTable from "./components/NumberCoveTable";
import { PlayerActions } from "./components/PlayerActions";
import type { BuildMode } from "./components/PlayerActions";
import { PLAYABLE_MAPS } from "./shared/maps";
import { SEAT_STYLES } from "./shared/model";
import type { IslandMap, Phase, SeatId, View } from "./shared/model";
import type { Action, JoinedSession, SeatSession, Session } from "./shared/protocol";

const ASSETS = "/assets/island";
type Route = { kind: "home" } | { kind: "room" | "screen"; code: string; invite: string };

function getRoute(): Route {
  const match = /^\/room\/([a-z0-9]{8})(\/screen)?\/?$/i.exec(location.pathname);
  if (match) {
    return {
      kind: match[2] ? "screen" : "room",
      code: match[1].toUpperCase(),
      invite: new URLSearchParams(location.search).get("invite") ?? "",
    };
  }
  return { kind: "home" };
}

function Brand({ room, screen }: { room?: string; screen?: boolean }) {
  const mark = <>
    <img width="56" height="50" src="/assets/island/sail.svg" alt="" />
    <span>海岛集市<small lang="en">ISLAND MARKET</small></span>
  </>;
  return <header className="site-header">
    {room ? <a className="brand" href="/" aria-label="Island Market home">{mark}</a> : <h1 className="brand">{mark}</h1>}
    <div className="header-controls">
      {room && <span className="header-room">{screen ? "公共屏" : "房间"} <strong>{room}</strong></span>}
      <BackgroundMusic />
    </div>
  </header>;
}

function JoinPage({ code, invite, joined, reason }: {
  code: string; invite: string; joined: (session: JoinedSession) => void; reason?: string;
}) {
  const [recover, setRecover] = useState(Boolean(reason) || !invite);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      joined(await roomRequest<JoinedSession>(roomApi(code, recover ? "recover" : "join"),
        recover ? { recoveryKey: key.trim() } : { invite, name: name.trim() }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "暂时无法入座。");
      setBusy(false);
    }
  }
  return <>
    <main className="entry-shell">
      <section className="entry-panel">
        <h1>{recover ? "恢复原席" : "加入牌桌"}</h1>
        <p>{reason ?? (recover ? "输入上次保存的恢复码，可把原席转移到这台设备。" : "填写昵称，加入朋友邀请的房间。")}</p>
        <form onSubmit={submit}>
          {recover ? <label className="field">
            <span>恢复码</span>
            <input name="recovery-key" autoComplete="off" autoCapitalize="off" spellCheck={false}
              maxLength={100} value={key} required onChange={(event) => setKey(event.target.value)} disabled={busy} />
          </label> : <label className="field">
            <span>昵称</span>
            <input name="name" autoComplete="nickname" placeholder="请输入昵称" maxLength={18}
              value={name} required onChange={(event) => setName(event.target.value)} disabled={busy} />
          </label>}
          {error && <p className="error-message" role="alert">{error}</p>}
          <button type="submit" className="primary" disabled={busy}>{busy ? "正在连接…" : recover ? "恢复席位" : "入座"}</button>
        </form>
        <div className="entry-links">
          {invite && <button type="button" className="text-button" onClick={() => { setRecover(!recover); setError(""); }}>
            {recover ? "使用邀请入座" : "我有恢复码"}
          </button>}
          <a href={`${roomPath(code)}/screen`}>打开公共屏</a>
        </div>
      </section>
    </main>
  </>;
}

function RecoveryDetails({ code, initialKey }: { code: string; initialKey?: string }) {
  const [key, setKey] = useState(initialKey);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function renew() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await roomRequest<{ recoveryKey: string }>(roomApi(code, "recovery-key"), {});
      setKey(response.recoveryKey);
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : "暂时无法生成恢复码。");
    } finally {
      setBusy(false);
    }
  }
  return <details className="recovery-details">
    <summary>{key ? "保存恢复码" : "换设备或找回席位"}</summary>
    <p>恢复码只用一次。换设备时，用它把原席转到新设备。</p>
    {key ? <div className="field-with-button">
      <label className="field"><span>恢复码</span><input value={key} readOnly onFocus={(event) => event.target.select()} /></label>
      <CopyButton value={key}>复制</CopyButton>
    </div> : <button type="button" className="secondary" disabled={busy} onClick={() => void renew()}>生成新恢复码</button>}
    {message && <p className="error-message" role="alert">{message}</p>}
  </details>;
}

function CopyButton({ value, children }: { value: string; children: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  async function copy() {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(value);
      } else {
        const field = document.createElement("textarea");
        field.value = value;
        field.style.position = "fixed";
        field.style.insetInlineStart = "-10000px";
        document.body.append(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw new Error();
        } finally {
          field.remove();
        }
      }
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return <><button type="button" className="secondary" onClick={() => void copy()}>{copied ? "已复制" : children}</button>
    {copied === false && <span className="sr-only" role="status">可手动选中并复制上方文字。</span>}</>;
}

function QR({ url }: { url: string }) {
  const [data, setData] = useState("");
  useEffect(() => {
    let active = true;
    void import("qrcode").then(({ toDataURL }) => toDataURL(url, {
      errorCorrectionLevel: "M", width: 260, margin: 3, color: { dark: "#193e3b", light: "#fffdf4" },
    })).then((image) => { if (active) setData(image); }).catch(() => {});
    return () => { active = false; };
  }, [url]);
  return data ? <img className="invite-qr" src={data} alt="邀请二维码" width="148" height="148" /> : null;
}

function Invitation({ code, invite }: { code: string; invite: string }) {
  const url = inviteUrl(code, invite);
  return <section className="invite-panel" aria-label="邀请玩家">
    <QR url={url} />
    <div className="invite-details">
      <h2>邀请玩家</h2>
      <p>朋友可扫码入座，或打开邀请链接。</p>
      <div className="field-with-button">
        <label className="field"><span>邀请链接</span><input value={url} readOnly onFocus={(event) => event.target.select()} /></label>
        <CopyButton value={url}>复制</CopyButton>
      </div>
    </div>
  </section>;
}

function playersName(view: View, id: SeatId | null) {
  return view.seats.find((seat) => seat.id === id)?.name ?? "玩家";
}

function Scoreboard({ view, gains }: { view: View; gains?: number[] }) {
  return <ol className="scoreboard" aria-label="公开比分" style={{ "--score-columns": view.seatCount } as CSSProperties}>
    {SEAT_STYLES.slice(0, view.seatCount).map((style, id) => {
      const seat = view.seats.find((player) => player.id === id);
      const mine = view.viewer === "player" && view.you.seatId === id;
      const gained = gains?.[id] ?? 0;
      const active = view.actor === id && view.phase !== "finished";
      const role = view.seatCount > 4 && view.phase !== "finished"
        ? id === view.primarySeatId ? "primary" : id === view.secondarySeatId ? "partner" : undefined
        : undefined;
      const awards = [
        view.awards.longestRoad === id && { id: "longest_road", name: "最长道路" },
        view.awards.largestArmy === id && { id: "largest_guard", name: "最大骑士" },
      ].filter((award): award is { id: string; name: string } => Boolean(award));
      return <li key={id} className="score-seat" data-active={active} data-seat={id} data-score={seat?.score}>
        <span className="seat-symbol" style={{ color: view.phase === "lobby" ? style.color : undefined, "--seat-color": style.color } as CSSProperties} role="img" aria-label={style.name}>{style.symbol}</span>
        <div className="score-person">
          <strong className="score-name" title={seat?.name}>{seat?.name.startsWith("电脑·")
            ? <><span className="score-name-prefix">电脑·</span>{seat.name.slice(3)}</>
            : seat?.name ?? "空席"}</strong>
          {mine && <span className="self-tag">你</span>}
          {active && <span className="sr-only">当前行动</span>}
          {role && <span className="score-role" data-role={role}>{role === "primary" ? "主行动" : "配对行动"}</span>}
          {seat && view.phase !== "lobby" && <div className="score-counts">
            <span className="resource-count" title="资源牌数量" aria-label={`资源牌 ${seat.resourceCount} 张`}>
              <svg aria-hidden="true" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                <rect x="7" y="2" width="9" height="13" rx="1.5" /><path d="M4 4 1.5 5l3 11.5 2-.5M9.5 5.5h4" />
              </svg>
              <span>资源</span> <b>{seat.resourceCount}</b>
              {gained > 0 && <span className="production-gain" title={`获得 ${gained} 张资源牌`}>+{gained}</span>}
            </span>
            <span title="发展卡数量" aria-label={`发展卡 ${seat.developmentCount} 张`}>
              <svg aria-hidden="true" viewBox="0 0 18 18" fill="currentColor">
                <path d="M3 17V2h3v3h2V2h2v3h2V2h3v15h-4v-4a2 2 0 0 0-4 0v4z" />
              </svg>
              <span>发展</span> <b>{seat.developmentCount}</b>
            </span>
            {awards.map((award) => <img key={award.id} src={`${ASSETS}/svg/awards/${award.id}.svg`} title={award.name} alt={award.name} />)}
          </div>}
        </div>
        {seat && view.phase !== "lobby" && <div className="seat-score" aria-label={`公开 ${seat.score} 分`}>
          <strong>{seat.score}</strong><span>分</span>
        </div>}
      </li>;
    })}
  </ol>;
}

function ConnectionStatus({ room }: { room: ActiveRoom }) {
  const ready = room.connection === "ready";
  return <span className="connection-status" data-ready={ready}><span aria-hidden="true" />
    {ready ? "已同步" : room.view ? "正在同步" : "正在连接"}</span>;
}

function StatusNotice({ room }: { room: ActiveRoom }) {
  if (!room.message) return null;
  return <div className="status-notice" role="alert"><span>{room.message}</span>
    <button type="button" className="text-button" onClick={room.clearMessage}>关闭提示</button>
  </div>;
}

function RoomMeta({ code, room, session, recoveryKey, lobby = false }: {
  code: string; room: ActiveRoom; session: SeatSession | null; recoveryKey?: string; lobby?: boolean;
}) {
  const screenLink = session && <a className="screen-link" href={`${roomPath(code)}/screen`} target="_blank" rel="noopener">打开公共屏</a>;
  return <>
    <div className="room-meta">
      <ConnectionStatus room={room} />
      {room.pending && <span className="pending-label" role="status">正在确认操作</span>}
      {!room.control.write && room.connection === "ready" && session && <button className="secondary" type="button" onClick={room.takeControl}>在本页接手</button>}
      {screenLink}
      {!lobby && session && <details className="room-menu">
        <summary>房间</summary>
        <div className="room-menu-content">
          {screenLink}
          {session.invite && <Invitation code={code} invite={session.invite} />}
          <RecoveryDetails code={code} initialKey={recoveryKey} />
        </div>
      </details>}
    </div>
    {room.connection === "ready" && session && !room.control.write && <p className="private-note" role="status">
      另一个页面正在控制这个席位。
    </p>}
    <StatusNotice room={room} />
  </>;
}

function Lobby({ code, map, view, room, session, recoveryKey }: {
  code: string; map: IslandMap; view: View; room: ActiveRoom; session: SeatSession | null; recoveryKey?: string;
}) {
  const ready = view.seats.length === view.seatCount;
  const canStart = view.viewer === "player" && view.you.actions.canStart;
  const locked = !room.control.write || room.connection !== "ready" || room.pending;
  return <main className="room-shell lobby-shell" data-phase={view.phase} data-version={view.version} data-connection={room.connection}>
    <RoomMeta code={code} room={room} session={session} recoveryKey={recoveryKey} lobby />
    <div className="lobby-grid">
      <section className="lobby-info">
        <div className="section-heading"><h1>等待开桌</h1><span>{view.seats.length} / {view.seatCount} 人</span></div>
        {view.rulesId === "house_37_v1" && <p className="room-rules"><strong>实验房规</strong></p>}
        <Scoreboard view={view} />
        {session?.host && <button className="primary start-game" type="button" disabled={!canStart || locked}
          onClick={() => room.sendAction({ type: "start" })}>开始游戏</button>}
        <p className="private-note">
          {ready ? (session?.host ? "全员已入座。" : "全员已入座，等房主开局。") : `${view.seatCount} 位玩家入座后，由房主开局。`}
        </p>
        {session?.invite && <Invitation code={code} invite={session.invite} />}
        {session && <RecoveryDetails code={code} initialKey={recoveryKey} />}
      </section>
      <section className="lobby-map">
        <div className="section-heading"><h2>{map.name}</h2><span>{map.tiles.length} 格 · {map.ports.length} 港</span></div>
        <MapPreview map={map} />
        <p>{map.description}</p>
      </section>
    </div>
  </main>;
}

const PHASE_LABEL: Record<Phase, string> = {
  lobby: "等待开桌", "setup-settlement": "放置村庄", "setup-road": "铺设道路", roll: "投骰",
  discard: "弃牌", robber: "移动盗贼", steal: "抽取资源", action: "交易与建造", "free-roads": "免费铺路", finished: "对局结束",
};

function Deadline({ view, offset }: { view: View; offset: number }) {
  const seconds = useRoomCountdown(view, offset);
  if (seconds === null) return null;
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return <div className="deadline" role="timer" data-testid="deadline" data-deadline-at={view.deadlineAt ?? undefined} data-overdue={seconds === 0}>
    <strong>{time}</strong>
    {view.pausedRemainingMs !== null ? <span>已暂停</span> : seconds === 0 ? <span>超时仍可操作</span> : <span>阶段计时</span>}
  </div>;
}

function TurnBanner({ room, view }: { room: ActiveRoom; view: View }) {
  const mine = view.viewer === "player" && view.you.seatId === view.actor;
  const setup = view.phase === "setup-settlement" || view.phase === "setup-road";
  const who = mine ? "轮到你" : playersName(view, view.actor);
  const paused = view.pausedRemainingMs !== null;
  const locked = !room.control.write || room.connection !== "ready" || room.pending;
  const hostAction = view.viewer === "player" && (view.you.actions.canPause || view.you.actions.canResume);
  if (view.winner) return <section className="winner-banner" data-testid="winner">
    <div><span>对局结束</span><h1>{playersName(view, view.winner.seatId)} 获胜</h1></div>
    <div className="winning-score"><strong>{view.winner.score}</strong><span>分</span></div>
  </section>;
  return <section className="turn-banner" data-mine={mine} aria-label="当前阶段">
    <svg className="turn-signal" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
      <path d="M8 35V5M3 35h10" stroke="#fff9e9" strokeWidth="3" strokeLinecap="round" />
      <path fill="currentColor" d="M10 7h15v14H10zm15 5h13l-5 7 5 7H25z" />
      <path fill="#083651" d="m25 21-6 0 6 5z" opacity=".45" />
      <path d="M10 7h5v14h-5z" fill="#fff9e9" />
    </svg>
    <div className="turn-main">
      <span>{setup ? `开局第 ${Math.floor((view.setupStep ?? 0) / view.seatCount) + 1} 轮` : `第 ${view.turn} 回合`}
        {view.rulesId === "house_37_v1" && " · 实验房规"}</span>
      <h1>{paused ? "对局暂停" : view.phase === "discard" ? `等待 ${view.discarding.length} 人弃牌` : `${who} · ${PHASE_LABEL[view.phase]}`}</h1>
      {view.primarySeatId !== null && view.secondarySeatId !== null && <div className="turn-pair" role="group" aria-label="本回合行动顺序">
        <span data-current={view.turnRole === "primary"}>主行动 <strong>{playersName(view, view.primarySeatId)}</strong></span>
        <span data-current={view.turnRole === "partner"}>配对行动 <strong>{playersName(view, view.secondarySeatId)}</strong></span>
      </div>}
    </div>
    <Deadline view={view} offset={room.clockOffset} />
    {hostAction && <button className="turn-host-button" type="button" disabled={locked}
      aria-label={paused ? "继续对局" : "暂停对局"} title={paused ? "继续对局" : "暂停对局"}
      onClick={() => room.sendAction({ type: paused ? "resume" : "pause" })}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path d={paused ? "M5 2 18 10 5 18Z" : "M4 3h4v14H4zm8 0h4v14h-4z"} />
      </svg>
    </button>}
  </section>;
}

function useReducedMotion() {
  const [reduce, setReduce] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => setReduce(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  return reduce;
}

function GameTable({ code, map, view, room, session, recoveryKey }: {
  code: string; map: IslandMap; view: View; room: ActiveRoom; session: SeatSession | null; recoveryKey?: string;
}) {
  const [build, setBuild] = useState<{ phaseId: number; mode: BuildMode | null } | null>(null);
  const feedback = useTableFeedback(view, room.syncKey);
  const reduceMotion = useReducedMotion();
  const privateView = view.viewer === "player" ? view : null;
  const locked = !room.control.write || room.pending || room.connection !== "ready" || view.pausedRemainingMs !== null;
  const mode = build?.phaseId === view.phaseId ? build.mode : null;
  const actions = privateView?.you.actions;
  const mine = view.actor === privateView?.you.seatId;
  const choices: BoardChoices = {};
  let pickHint = "";
  if (!locked && actions) {
    if (view.phase === "setup-settlement" && mine) {
      choices.vertices = actions.settlements;
      pickHint = "点圆圈直接建村";
    }
    if ((view.phase === "setup-road" || view.phase === "free-roads") && mine) {
      choices.edges = actions.roads;
      pickHint = "选择亮色边线，铺设道路。";
    }
    if (view.phase === "robber" && mine) {
      choices.tiles = actions.robberTiles;
      pickHint = "选择一个亮边地块，移动盗贼。";
    }
    if (view.phase === "action" && mine) {
      if (mode === "settlement") {
        choices.vertices = actions.settlements;
        pickHint = "选择亮色路口建村。";
      }
      if (mode === "city") {
        choices.vertices = actions.cities;
        pickHint = "选择亮色村庄升级。";
      }
      if (mode === "road") {
        choices.edges = actions.roads;
        pickHint = "选择亮色边线建路。";
      }
    }
  }
  const optionCount = choices.vertices?.length ?? choices.edges?.length ?? choices.tiles?.length ?? 0;
  const popup = useTableSheet(privateView, optionCount > 0);
  function pick(kind: PickKind, id: string) {
    if (locked) return;
    const action: Action | null = kind === "tile" && choices.tiles?.includes(id)
      ? { type: "move-robber", tileId: id }
      : kind === "edge" && choices.edges?.includes(id)
        ? { type: "place-road", edgeId: id }
        : kind === "vertex" && choices.vertices?.includes(id)
          ? mode === "city" ? { type: "upgrade-city", vertexId: id } : { type: "place-settlement", vertexId: id }
          : null;
    if (action) {
      popup.select(null);
      room.sendAction(action);
    }
  }
  function choose(next: BuildMode | null) {
    setBuild({ phaseId: view.phaseId, mode: next });
    if (next) popup.select(null);
  }
  return <main className={`room-shell table-shell${privateView ? "" : " public-table"}`}
    data-phase={view.phase} data-version={view.version} data-actor={view.actor ?? undefined} data-connection={room.connection}
    data-turn-role={view.turnRole}>
    <RoomMeta code={code} room={room} session={session} recoveryKey={recoveryKey} />
    <TurnBanner room={room} view={view} />
    {view.viewer === "public" && view.tableOffer && <QuoteSummary offer={view.tableOffer} seats={view.seats} />}
    <div id="table-roster">
      <Scoreboard view={view} gains={feedback.production?.gains} />
      {privateView && <button type="button" className="roster-open" aria-label="查看公开比分" aria-controls="table-sheet"
        aria-expanded={popup.sheet === "roster"} onClick={() => popup.select("roster")} />}
    </div>
    <div className="table-grid">
      <div className="table-board-column">
        <section id="table-board" className="map-panel" aria-label="棋盘">
          <div className="section-heading"><h2>{map.name}</h2><span>{map.tiles.length} 格 · {map.ports.length} 港</span></div>
          {pickHint && <p className="map-instruction" role="status">
            {pickHint}{view.phase === "setup-settlement" && <span className="preview-tip">，「选择路口」可预览</span>}
          </p>}
          <IslandBoard map={map} buildings={view.buildings} roads={view.roads} robberTileId={view.robberTileId}
            onMobileList={() => popup.select("positions")}
            choices={choices} piece={feedback.piece} producing={feedback.production?.tiles} onPick={pick} />
        </section>
      </div>
      <aside className="table-controls" aria-label={privateView ? "我的操作" : "公共状态"}>
        {privateView && <TableDock view={privateView} sheet={popup.sheet} select={popup.select} locked={locked} send={room.sendAction} />}
        {popup.sheet && <div className="table-scrim" aria-hidden="true" onClick={() => popup.select(null)} />}
        <div id="table-sheet" data-panel={popup.sheet} role={popup.sheet ? "dialog" : undefined} aria-label={popup.label ?? undefined}>
          {popup.sheet && <button ref={popup.close} type="button" className="sheet-close" aria-label="关闭弹窗"
            onClick={() => popup.select(null)}>×</button>}
          <div className="table-sheet-body" ref={popup.body}>
            {popup.sheet === "positions" && <section className="private-panel sheet-positions">
              <div className="section-heading">
                <h2>{choices.vertices ? (mode === "city" ? "升级城市" : "放置村庄") : choices.edges ? "铺设道路" : "移动盗贼"}</h2>
                <span>{optionCount} 处可选</span>
              </div>
              <PositionPicker map={map} choices={choices} onPick={pick} opening={view.phase === "setup-settlement"}
                buildings={view.buildings} roads={view.roads} robberTileId={view.robberTileId} />
            </section>}
            {popup.sheet === "roster" && <section className="private-panel sheet-scores">
              <h2>公开比分</h2><Scoreboard view={view} />
            </section>}
            <DicePanel roll={view.roll} canRoll={Boolean(actions?.canRoll)} disabled={locked}
              onLanded={feedback.onLanded} onRoll={() => room.sendAction({ type: "roll" })} syncKey={room.syncKey} reducedMotion={reduceMotion} />
            {privateView && <PlayerActions key={view.phaseId} view={privateView} locked={locked} send={room.sendAction}
              mode={mode} choose={choose} marketOpen={popup.sheet === "market"} />}
          </div>
        </div>
      </aside>
    </div>
  </main>;
}

function LiveRoom({ code, session, invite, recoveryKey, joined }: {
  code: string; session: SeatSession | null; invite: string; recoveryKey?: string; joined: (session: JoinedSession) => void;
}) {
  const room = useRoom(code, session);
  useRememberRoom(code, room.view?.viewer === "player", room.view?.phase === "finished");
  if (room.credentialLost && session) return <JoinPage code={code} invite={invite} joined={joined} reason={room.message} />;
  const view = room.view;
  const map = view && view.gameKind !== "number-cove" && PLAYABLE_MAPS.find(
    ({ id, templateVersion }) => id === view.mapId && templateVersion === view.templateVersion,
  );
  return <>
    {!view ? <main className="entry-shell">
      <section className="entry-panel connection-panel" data-connection={room.connection}>
        <h1>{session ? "正在连接牌桌" : "正在连接公共屏"}</h1>
        <p>{room.connection === "reconnecting" ? "连接中断，正在尝试同步。" : "等待房间发送最新局面。"}</p>
        <button className="secondary" type="button" onClick={room.reconnect}>立即重连</button>
        <StatusNotice room={room} />
      </section>
    </main> : view.gameKind === "number-cove" ? <main className="room-shell">
      <RoomMeta code={code} room={room} session={session} recoveryKey={recoveryKey} />
      <NumberCoveTable room={room} />
    </main> : !map ? <main className="entry-shell">
      <section className="entry-panel"><h1>需要更新棋盘</h1><p>此页面缺少房间使用的地图版本。</p>
        <button className="primary" type="button" onClick={() => location.reload()}>刷新页面</button>
      </section>
    </main> : view.phase === "lobby" ? (
      <Lobby code={code} map={map} view={view} room={room} session={session} recoveryKey={recoveryKey} />
    ) : <GameTable code={code} map={map} view={view} room={room} session={session} recoveryKey={recoveryKey} />}
  </>;
}

function PlayerRoom({ code, invite, initial, onJoined }: {
  code: string; invite: string; initial?: JoinedSession; onJoined: (session: JoinedSession) => void;
}) {
  const [session, setSession] = useState<Session | null>(initial ?? null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (initial) {
      setSession(initial);
      return;
    }
    const controller = new AbortController();
    sessionFor(code, controller.signal).then(setSession).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "无法连接到房间。");
    });
    return () => controller.abort();
  }, [code, initial, attempt]);
  if (error && !session) return <><main className="entry-shell">
    <section className="entry-panel"><h1>无法连接房间</h1><p role="alert">{error}</p>
      <button className="primary" type="button" onClick={() => { setError(""); setAttempt(attempt + 1); }}>重试</button>
    </section>
  </main></>;
  if (!session) return <><main className="entry-shell">
    <section className="entry-panel"><h1>正在查找席位</h1><p role="status">正在连接房间。</p></section>
  </main></>;
  if (session.kind === "guest") return <JoinPage code={code} invite={invite} joined={onJoined} />;
  return <LiveRoom key={initial?.recoveryKey ?? `${session.gameId}:${session.seatId}`} code={code} session={session}
    invite={invite} recoveryKey={initial?.recoveryKey} joined={onJoined} />;
}

export default function App() {
  const [route, setRoute] = useState(getRoute);
  const [joined, setJoined] = useState<JoinedSession>();
  useEffect(() => {
    const pop = () => setRoute(getRoute());
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  function navigate(url: string, replace = false) {
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    window.scrollTo(0, 0);
    setRoute(getRoute());
  }
  function enter(session: JoinedSession) {
    setJoined(session);
    navigate(roomPath(session.roomCode), route.kind === "room");
  }
  const content = route.kind === "home"
    ? <Home created={enter} open={navigate} />
    : route.kind === "screen"
      ? <LiveRoom key={`screen-${route.code}`} code={route.code} invite="" session={null} joined={enter} />
      : <PlayerRoom key={route.code} code={route.code} invite={route.invite}
          initial={joined?.roomCode === route.code ? joined : undefined} onJoined={enter} />;
  return <div className={route.kind === "home" ? "home-page" : undefined}>
    <Brand room={route.kind === "home" ? undefined : route.code} screen={route.kind === "screen"} />
    {content}
  </div>;
}
