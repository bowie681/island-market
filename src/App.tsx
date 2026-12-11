import { useEffect, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { createNumberRoom, createRoom, inviteUrl, ROOM_CODE, roomApi, roomPath, roomRequest, sessionFor } from "./client/http";
import { useRoom, useRoomCountdown } from "./client/useRoom";
import type { ActiveRoom } from "./client/useRoom";
import { BackgroundMusic } from "./components/BackgroundMusic";
import { useTableFeedback } from "./components/useTableFeedback";
import { QuoteSummary } from "./components/TableMarket";
import { TableDock } from "./components/TableDock";
import { DicePanel } from "./components/DicePanel";
import { IslandBoard, IslandSilhouette, MapPreview } from "./components/IslandBoard";
import type { BoardChoices, PickKind } from "./components/IslandBoard";
import NumberCoveTable from "./components/NumberCoveTable";
import { PlayerActions } from "./components/PlayerActions";
import type { BuildMode } from "./components/PlayerActions";
import { mapsForSeats, PLAYABLE_MAPS } from "./shared/maps";
import { SEAT_STYLES, WINNING_SCORE } from "./shared/model";
import type { IslandMap, Phase, SeatCount, SeatId, View } from "./shared/model";
import type { Action, JoinedSession, SeatSession, Session } from "./shared/protocol";

const ASSETS = "/assets/island";
const SEAT_OPTIONS = [4, 5, 6, 7, 8] as const satisfies readonly SeatCount[];
const GAMES = [{ id: "island", name: "Island Market" }, { id: "number-cove", name: "Number Cove" }] as const;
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
  return <header className="site-header">
    <a className="brand" href="/" aria-label="Island Market home">
      <svg width="38" height="38" fill="none" viewBox="0 0 40 40" aria-hidden="true">
        <path d="M20 3.4 34.4 11.7V28.3L20 36.6 5.6 28.3V11.7Z" fill="#285b55" />
        <path d="m9 24 7.5-10.4 4.7 6.2 3.2-3.5 6.6 7.7M10 27.7c2.5 1.7 5 1.7 7.5 0s5-1.7 7.5 0c1.8 1.2 3.6 1.5 5.5.7" stroke="#f2e4b8" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="25.7" cy="12.6" r="1.6" fill="#efb866" />
      </svg>
      <span lang="en">Island Market</span>
    </a>
    <div className="header-controls">
      {room && <span className="header-room">{screen ? "公共屏" : "房间"} <strong>{room}</strong></span>}
      <BackgroundMusic />
    </div>
  </header>;
}

function Home({ created, open }: { created: (session: JoinedSession) => void; open: (url: string) => void }) {
  const [game, setGame] = useState<(typeof GAMES)[number]["id"]>("island");
  const [seatCount, setSeatCount] = useState<SeatCount>(4);
  const [mapId, setMapId] = useState(PLAYABLE_MAPS[0].id);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [joinError, setJoinError] = useState("");
  const maps = mapsForSeats(seatCount);
  const map = maps.find((option) => option.id === mapId) ?? maps[0];
  const create = async (practice = false) => {
    if ((!practice && !name.trim()) || busy) return;
    setBusy(true);
    setError("");
    try {
      const session = game === "island"
        ? await createRoom(name.trim() || "岛主", map.id, seatCount, practice)
        : await createNumberRoom(name.trim(), seatCount);
      created(session);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "暂时无法创建房间。");
      setBusy(false);
    }
  };
  function join(event: FormEvent) {
    event.preventDefault();
    const code = target.trim().toUpperCase();
    if (ROOM_CODE.test(code)) {
      open(roomPath(code));
      return;
    }
    try {
      const url = new URL(target.trim(), location.origin);
      const path = /^\/room\/([a-z0-9]{8})(\/screen)?\/?$/i.exec(url.pathname);
      if (url.origin !== location.origin || !path || !ROOM_CODE.test(path[1].toUpperCase())) throw new Error();
      open(url.pathname + url.search);
    } catch {
      setJoinError("请输入 8 位房间号或本站邀请链接。");
    }
  }
  return <main className="home-shell">
      <div className="home-copy">
        <h1 lang="en">Island Market</h1>
        <p>{game === "island"
          ? `一个人和三名电脑试玩，或约 4 至 8 人围桌。轮流投骰、交易与建造，先拿到 ${WINNING_SCORE} 分的玩家获胜。`
          : "4 至 8 人一起猜数。每人选一个数字，等全桌提交后一起揭晓。"}</p>
        <div className="home-shortcuts">
          {game === "island" && seatCount === 4 && <button type="button" className="primary" disabled={busy}
            onClick={() => void create(true)}>单人试玩</button>}
          <a href="#join-room">加入已有房间</a>
        </div>
      </div>
      <figure className="home-visual">
        {game === "island" ? <>
          <MapPreview key={map.id} map={map} />
          <figcaption><strong>{map.name}</strong><span>{map.tiles.length} 个地块 · {map.ports.length} 个港口</span></figcaption>
        </> : <img src={`${ASSETS}/table.webp`} alt="由木制村庄、六边形地块与陶骰组成的海岛棋桌" width="1152" height="960" />}
      </figure>
      <section className="home-panel" aria-labelledby="create-heading">
        <h2 id="create-heading">创建房间</h2>
        <form onSubmit={(event) => { event.preventDefault(); void create(); }}>
          <fieldset className="home-options game-options">
            <legend>选择游戏</legend>
            {GAMES.map((option) => <label key={option.id} className="home-option">
              <input type="radio" name="game" value={option.id} checked={game === option.id}
                disabled={busy} onChange={() => { setGame(option.id); setError(""); }} />
              <span>{option.name}</span>
            </label>)}
          </fieldset>
          <fieldset className="home-options seat-options">
            <legend>独立席位</legend>
            {SEAT_OPTIONS.map((count) => <label key={count} className="home-option">
              <input type="radio" name="seat-count" value={count} checked={seatCount === count}
                disabled={busy} onChange={() => { setSeatCount(count); setError(""); }} />
              <span>{count} 人</span>
            </label>)}
          </fieldset>
          {game === "island" && seatCount > 4 && <p className="room-rules" aria-live="polite">
            <strong>{seatCount >= 7 ? "实验房规" : "配对规则"}</strong>
            <span>主行动结束后，由本回合的配对玩家行动。</span>
          </p>}
          <label className="field">
            <span>昵称</span>
            <input name="name" autoComplete="nickname" value={name} onChange={(event) => setName(event.target.value)}
              placeholder="请输入昵称" maxLength={18} required disabled={busy} />
          </label>
          {game === "island" && <fieldset className="map-picker">
            <legend>选择地图</legend>
            {maps.map((option) => <label key={option.id} className="map-option" data-selected={map.id === option.id}>
              <input type="radio" name="map" value={option.id} checked={map.id === option.id}
                aria-label={option.name} disabled={busy} onChange={() => setMapId(option.id)} />
              <IslandSilhouette map={option} />
              <span><strong>{option.name}</strong><small>{option.focus}</small></span>
            </label>)}
          </fieldset>}
          {game === "island" && <p className="map-description" aria-live="polite">{map.description}</p>}
          {error && <p className="error-message" role="alert">{error}</p>}
          <button type="submit" className="primary home-create" disabled={busy}>{busy ? "正在创建…" : "创建房间"}</button>
        </form>
        <form id="join-room" className="home-join" onSubmit={join}>
          <label className="field"><span>已有房间</span>
            <input value={target} onChange={(event) => { setTarget(event.target.value); setJoinError(""); }}
              name="room" placeholder="房间号或邀请链接" required />
          </label>
          <button className="secondary" type="submit">前往房间</button>
          {joinError && <p className="error-message" role="alert">{joinError}</p>}
        </form>
      </section>
    </main>;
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
        <span className="seat-symbol" style={{ color: style.color }} role="img" aria-label={style.name}>{style.symbol}</span>
        <div className="score-person">
          <strong className="score-name" title={seat?.name}>{seat?.name ?? "空席"}</strong>
          {mine && <span className="self-tag">你</span>}
          {active && <span className="sr-only">当前行动</span>}
          {role && <span className="score-role" data-role={role}>{role === "primary" ? "主行动" : "配对行动"}</span>}
          {seat && view.phase !== "lobby" && <div className="score-counts">
            <span className="resource-count" title="资源牌数量" aria-label={`资源牌 ${seat.resourceCount} 张`}>
              资源 <b>{seat.resourceCount}</b>
              {gained > 0 && <span className="production-gain" title={`获得 ${gained} 张资源牌`}>+{gained}</span>}
            </span>
            <span title="发展卡数量" aria-label={`发展卡 ${seat.developmentCount} 张`}>发 {seat.developmentCount}</span>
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
  return <>
    <div className="room-meta">
      <ConnectionStatus room={room} />
      {room.pending && <span className="pending-label" role="status">正在确认操作</span>}
      {!room.control.write && room.connection === "ready" && session && <button className="secondary" type="button" onClick={room.takeControl}>在本页接手</button>}
      {session && <a className="screen-link" href={`${roomPath(code)}/screen`} target="_blank" rel="noopener">打开公共屏</a>}
      {!lobby && session && <details className="room-menu">
        <summary>房间</summary>
        <div className="room-menu-content">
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
  return <div className="deadline" data-testid="deadline" data-deadline-at={view.deadlineAt ?? undefined} data-overdue={seconds === 0}>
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
      onClick={() => room.sendAction({ type: paused ? "resume" : "pause" })}>{paused ? "继续对局" : "暂停对局"}</button>}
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
  const boardRef = useRef<HTMLElement>(null);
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
      pickHint = "选择亮色路口，放置村庄。";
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
  function pick(kind: PickKind, id: string) {
    if (locked) return;
    const action: Action | null = kind === "tile" && choices.tiles?.includes(id)
      ? { type: "move-robber", tileId: id }
      : kind === "edge" && choices.edges?.includes(id)
        ? { type: "place-road", edgeId: id }
        : kind === "vertex" && choices.vertices?.includes(id)
          ? mode === "city" ? { type: "upgrade-city", vertexId: id } : { type: "place-settlement", vertexId: id }
          : null;
    if (action) room.sendAction(action);
  }
  function choose(next: BuildMode | null) {
    setBuild({ phaseId: view.phaseId, mode: next });
    if (next && matchMedia("(max-width: 760px)").matches) {
      boardRef.current?.scrollIntoView({ behavior: reduceMotion ? "instant" : "smooth", block: "nearest" });
    }
  }
  return <main className={`room-shell table-shell${privateView ? "" : " public-table"}`}
    data-phase={view.phase} data-version={view.version} data-actor={view.actor ?? undefined} data-connection={room.connection}
    data-turn-role={view.turnRole}>
    <RoomMeta code={code} room={room} session={session} recoveryKey={recoveryKey} />
    <TurnBanner room={room} view={view} />
    {view.viewer === "public" && view.tableOffer && <QuoteSummary offer={view.tableOffer} seats={view.seats} />}
    <div id="table-roster"><Scoreboard view={view} gains={feedback.production?.gains} /></div>
    <div className="table-grid">
      <div className="table-board-column">
        <section id="table-board" ref={boardRef} className="map-panel" aria-label="棋盘">
          <div className="section-heading"><h2>{map.name}</h2><span>{map.tiles.length} 格 · {map.ports.length} 港</span></div>
          {pickHint && <p className="map-instruction" role="status">{pickHint}</p>}
          <IslandBoard map={map} buildings={view.buildings} roads={view.roads} robberTileId={view.robberTileId}
            choices={choices} piece={feedback.piece} producing={feedback.production?.tiles} onPick={pick} />
        </section>
      </div>
      <aside className="table-controls" aria-label={privateView ? "我的操作" : "公共状态"}>
        {privateView && <TableDock view={privateView} picking={Boolean(pickHint)} locked={locked} send={room.sendAction} />}
        <DicePanel roll={view.roll} canRoll={Boolean(actions?.canRoll)} disabled={locked}
          onLanded={feedback.onLanded} onRoll={() => room.sendAction({ type: "roll" })} syncKey={room.syncKey} reducedMotion={reduceMotion} />
        {privateView && <PlayerActions key={view.phaseId} view={privateView} locked={locked} send={room.sendAction} mode={mode} choose={choose} />}
      </aside>
    </div>
  </main>;
}

function LiveRoom({ code, session, invite, recoveryKey, joined }: {
  code: string; session: SeatSession | null; invite: string; recoveryKey?: string; joined: (session: JoinedSession) => void;
}) {
  const room = useRoom(code, session);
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
