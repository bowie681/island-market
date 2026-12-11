import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import {
  countCards, DEVELOPMENT_LABEL, RESOURCES, RESOURCE_LABEL, SEAT_STYLES,
} from "../src/shared/model";
import type { PlayerView, Resource, SeatCount, SeatId, View } from "../src/shared/model";
import type { Action, Command, Receipt, ServerMessage } from "../src/shared/protocol";
import templates from "../island-maps.json" with { type: "json" };
import { createTestTable, openTablePeers, openingAction, synchronized } from "../scripts/room-test-client.mjs";
import { chooseAction, chooseDiscard, choosePartnerBankTrade } from "../src/game/strategy";

const MAP = templates.maps[0];
const INDEX_ORDER = [0, 1, 2, 3, 3, 2, 1, 0];
const NAMES = ["小林", "小周", "小谢", "小何"];
const WAIT = { intervals: [15, 35, 75, 150], timeout: 8_000 };

class SeatBrowser {
  view: View | null = null;
  requests: Command[] = [];
  replies = new Map<string, Receipt>();
  syncs: Extract<ServerMessage, { type: "sync" }>[] = [];
  dropNextRoll = false;
  droppedRollId: string | null = null;
  holdTradeResponse: ((forward: () => void) => void) | null = null;
  holdNextPong = false;
  releasePong: (() => void) | null = null;
  appErrors: string[] = [];
  maxViewBytes = 0;
  onView?: (view: View) => void;

  constructor(public page: Page, public context: BrowserContext) {}

  private trackRequest(raw: string | Buffer) {
    if (typeof raw !== "string" || !raw.startsWith("{")) return;
    const message = JSON.parse(raw);
    if (message.type !== "command") return;
    this.requests.push(message as Command);
    return message as Command;
  }

  private trackServer(raw: string | Buffer) {
    if (typeof raw !== "string" || !raw.startsWith("{")) return;
    const message = JSON.parse(raw) as ServerMessage;
    if (message.type === "receipt") this.replies.set(message.receipt.id, message.receipt);
    if ((message.type === "sync" || message.type === "snapshot") && message.view.gameKind === "island") {
      this.view = message.view;
      this.maxViewBytes = Math.max(this.maxViewBytes, Buffer.byteLength(raw));
      this.onView?.(message.view);
    }
    if (message.type === "sync") this.syncs.push(message);
    return message;
  }

  async track({ allowModels = false, intercept = true } = {}) {
    this.page.on("pageerror", (error) => this.appErrors.push(error.message));
    if (!allowModels) await this.page.route("**/assets/island/glb/**", (route) => route.abort());
    const roomSocket = /\/api\/rooms\/[^/]+\/ws(?:\?|$)/;
    if (!intercept) {
      this.page.on("websocket", (socket) => {
        if (!roomSocket.test(socket.url())) return;
        socket.on("framesent", ({ payload }) => this.trackRequest(payload));
        socket.on("framereceived", ({ payload }) => this.trackServer(payload));
      });
      return;
    }
    await this.page.routeWebSocket(roomSocket, (browser) => {
      const server = browser.connectToServer();
      let drop: string | null = null;
      let interrupted = false;

      browser.onMessage((raw) => {
        const command = this.trackRequest(raw);
        if (this.dropNextRoll && command?.action.type === "roll") drop = command.id;
        if (this.holdTradeResponse && (command?.action.type === "respond-trade" || command?.action.type === "confirm-trade")) {
          const hold = this.holdTradeResponse;
          this.holdTradeResponse = null;
          hold(() => server.send(raw));
          return;
        }
        if (!interrupted) server.send(raw);
      });
      server.onMessage((raw) => {
        if (interrupted) return;
        if (raw === "pong" && this.holdNextPong) {
          this.holdNextPong = false;
          this.releasePong = () => browser.send(raw);
          return;
        }
        const message = this.trackServer(raw);
        if (message?.type === "receipt" && message.receipt.id === drop && message.receipt.ok) {
          this.dropNextRoll = false;
          this.droppedRollId = drop;
          interrupted = true;
          void browser.close({ code: 1012, reason: "Test interrupted after commit" });
          return;
        }
        browser.send(raw);
      });
    });
  }

  player(): PlayerView {
    if (this.view?.viewer !== "player") throw new Error("Player view is unavailable");
    return this.view;
  }

  button(name: string) {
    return this.page.getByRole("button", { name, exact: true });
  }

  quoteButton(name: string) {
    return this.page.getByRole("region", { name: "当前全桌报价" }).getByRole("button", { name, exact: true });
  }

  async waitVersion(version: number) {
    await expect.poll(() => this.view?.version ?? 0, WAIT).toBeGreaterThanOrEqual(version);
    await expect.poll(async () => Number(await this.page.locator("[data-version]").getAttribute("data-version")), WAIT)
      .toBeGreaterThanOrEqual(version);
  }
}

async function openSeat(browser: Browser, baseURL: string, width: number, options?: Parameters<SeatBrowser["track"]>[0]) {
  const context = await browser.newContext({
    baseURL, viewport: { width, height: 780 }, reducedMotion: "reduce", hasTouch: width < 500, isMobile: width < 500,
  });
  const tab = new SeatBrowser(await context.newPage(), context);
  await tab.track(options);
  return tab;
}

async function submit(tab: SeatBrowser, action: Action["type"], run: () => Promise<unknown>): Promise<Receipt> {
  const offset = tab.requests.length;
  const view = tab.player();
  await run();
  let commandId = "";
  await expect.poll(() => {
    commandId = tab.requests.slice(offset).find((msg) => msg.action.type === action)?.id ?? "";
    return commandId;
  }, { ...WAIT, message: `Seat ${view.you.seatId + 1} sends ${action} in turn ${view.turn} (${view.turnRole}/${view.phase})` }).not.toBe("");
  await expect.poll(() => tab.replies.has(commandId), { ...WAIT, message: `The worker acknowledges ${action}` }).toBe(true);
  const receipt = tab.replies.get(commandId)!;
  if (receipt.ok) await tab.waitVersion(receipt.version);
  return receipt;
}

async function assertSubmitted(tab: SeatBrowser, action: Action["type"], run: () => Promise<unknown>) {
  const receipt = await submit(tab, action, run);
  expect(receipt.ok, receipt.ok ? undefined : receipt.error).toBe(true);
  return receipt;
}

function pick(tab: SeatBrowser, kind: "tile" | "vertex" | "edge", id: string) {
  return tab.page.locator(`[data-${kind}-id="${id}"][data-pickable="true"]`);
}

async function showPanel(tab: SeatBrowser, name: string) {
  const button = tab.button(name);
  if (await button.isVisible() && await button.getAttribute("aria-expanded") !== "true") await button.click();
}

async function chooseMode(tab: SeatBrowser, name: string) {
  await showPanel(tab, "回合操作");
  const button = tab.button(name);
  if (await button.getAttribute("aria-pressed") !== "true") await button.click();
  else if (name !== "银行交易") await showPanel(tab, "棋盘");
}

function endButton(tab: SeatBrowser) {
  const view = tab.player();
  return tab.button(view.seatCount === 4 ? "结束回合" : view.turnRole === "partner" ? "结束配对行动" : "结束主行动");
}

async function useUI(tab: SeatBrowser, action: Action) {
  return submit(tab, action.type, async () => {
    switch (action.type) {
      case "roll":
        return await tab.button("掷骰子").isVisible() ? tab.button("掷骰子").click() : tab.button("投骰").click();
      case "place-road":
        if (tab.player().phase === "action") await chooseMode(tab, "建路");
        return pick(tab, "edge", action.edgeId).click();
      case "place-settlement":
        if (tab.player().phase === "action") await chooseMode(tab, "建村");
        return pick(tab, "vertex", action.vertexId).click();
      case "upgrade-city":
        await chooseMode(tab, "升级城市");
        return pick(tab, "vertex", action.vertexId).click();
      case "move-robber":
        await showPanel(tab, "棋盘");
        return pick(tab, "tile", action.tileId).click();
      case "steal":
        return tab.page.locator(`[data-steal-seat-id="${action.targetSeatId}"]`).click();
      case "discard":
        for (const item of RESOURCES) {
          if (action.cards[item]) await tab.page.getByLabel(`弃牌${RESOURCE_LABEL[item]}数量`).fill(String(action.cards[item]));
        }
        return tab.button("确认弃牌").click();
      case "skip-free-roads":
        await showPanel(tab, "铺路操作");
        return tab.button("结束铺路").click();
      case "buy-development":
        await showPanel(tab, "回合操作");
        return tab.button("买发展卡").click();
      case "end-turn": {
        await showPanel(tab, "回合操作");
        const button = endButton(tab);
        await expect(button).toBeEnabled();
        return button.press("Enter");
      }
      case "bank-trade":
        await chooseMode(tab, "银行交易");
        await tab.page.getByLabel("交给银行").selectOption(action.give);
        await tab.page.getByLabel("从银行取得").selectOption(action.want);
        return tab.button("确认交换").click();
      case "play-development": {
        await showPanel(tab, "手牌");
        const { development } = tab.player().you;
        const card = development.find(({ id }) => id === action.cardId)!;
        const index = development.filter(({ kind }) => kind === card.kind).findIndex(({ id }) => id === card.id);
        const article = tab.page.locator(`[data-card-kind="${card.kind}"]`).nth(index);
        const play = article.getByRole("button", { name: `打出${DEVELOPMENT_LABEL[card.kind]}` });
        if (!action.resource && !action.resources) return play.click();
        const field = action.resource ? "指定资源" : "第一张资源";
        if (!await article.getByLabel(field).isVisible()) await play.click();
        await article.getByLabel(field).selectOption(action.resource ?? action.resources![0]);
        if (action.resources?.[1]) await article.getByLabel("第二张资源").selectOption(action.resources[1]);
        return article.getByRole("button", { name: `确认${DEVELOPMENT_LABEL[card.kind]}` }).click();
      }
      default:
        throw new Error(`Unhandled simulated player action: ${action.type}`);
    }
  });
}

async function openMarket(tab: SeatBrowser) {
  await showPanel(tab, "集市");
  const market = tab.page.locator("details#table-market");
  if (await market.getAttribute("open") === null) await market.locator("summary").click();
}

async function broadcast(tab: SeatBrowser, give: Resource, want: Resource, extraGive?: Resource) {
  return assertSubmitted(tab, "offer-trade", async () => {
    await openMarket(tab);
    await tab.button(`增加给出${RESOURCE_LABEL[give]}`).click();
    if (extraGive) await tab.button(`增加给出${RESOURCE_LABEL[extraGive]}`).click();
    await tab.button(`增加索取${RESOURCE_LABEL[want]}`).click();
    await tab.button("向全桌报价").click();
  });
}

async function negotiate(tabs: SeatBrowser[], table: SeatBrowser, host: SeatBrowser) {
  const others = tabs.filter(tab => tab !== host);
  const all = [...tabs, table];
  const sync = (version: number) => Promise.all(all.map(tab => tab.waitVersion(version)));
  await sync(host.player().version);
  const before = tabs.map(tab => tab.player().you.hand);
  const names = host.player().seats.map(seat => seat.name);
  const want = RESOURCES.find(resource => others.filter(tab => tab.player().you.hand[resource] > 0).length >= 2
    && RESOURCES.some(give => give !== resource && host.player().you.hand[give] > 0))!;
  expect(want, "Two opening seats can bid for the same offer").toBeDefined();
  const give = RESOURCES.find(resource => resource !== want && host.player().you.hand[resource] > 0)!;
  const [first, chosen] = others.filter(tab => tab.player().you.hand[want] > 0);
  const chosenId = chosen.player().you.seatId;
  const confirm = () => host.button(`确认与${names[chosenId]}成交`).click();

  await test.step("broadcast on all phones, revise terms and confirm one of two willing seats", async () => {
    const extraGive = RESOURCES.find(resource => resource !== want && resource !== give && host.player().you.hand[resource] > 0)!;
    expect(extraGive).toBeDefined();
    const offer = await broadcast(host, give, want, extraGive);
    await sync(offer.version);
    const listing = host.player().you.marketOffer!;
    for (const tab of tabs) {
      expect(tab.player().you.marketOffer).toEqual(listing);
      await expect(tab.page.locator("#table-market")).toHaveAttribute("data-offer-id", listing.id);
      expect(tab.player().you.offers).toEqual([]);
    }
    expect(table.view?.viewer).toBe("public");
    expect(JSON.stringify(table.view)).not.toContain(listing.id);
    const screenQuote = table.page.getByRole("region", { name: "当前全桌报价" });
    await table.page.reload();
    await expect(screenQuote).toBeInViewport();
    await expect(table.page.locator(".pocket-hand")).toHaveCount(0);
    const viewer = first.page;
    await viewer.evaluate(() => window.scrollTo(0, 0));
    for (const client of [viewer, table.page]) {
      const quote = client.getByRole("region", { name: "当前全桌报价" });
      await expect(quote).toBeInViewport({ ratio: 1 });
      await expect(quote.locator(".quote-seller")).toContainText(names[0]);
      await expect(quote.locator("dd").first()).toContainText(RESOURCE_LABEL[give] + "×1");
      await expect(quote.locator("dd").last()).toHaveText(RESOURCE_LABEL[want] + "×1");
      await expect(client.locator("#table-roster .resource-count")).toHaveCount(tabs.length);
    }
    await expect(viewer.locator(".pocket-hand")).toBeInViewport({ ratio: 1 });
    await expect(viewer.locator(".pocket-resource b")).toHaveText(RESOURCES.map(resource => String(first.player().you.hand[resource])));
    await viewer.screenshot({ path: test.info().outputPath("phone-board-and-offer.png") });
    await table.page.screenshot({ path: test.info().outputPath("public-board-and-offer.png") });
    const waiting = host.page.locator(".market-replies > div").filter({ has: host.page.getByText("待回应", { exact: true }) });
    const firstName = names[first.player().you.seatId];
    await expect(waiting).toContainText(firstName);
    await expect(host.page.locator(".quote-summary button")).toHaveCount(0);
    await expect(screenQuote.getByRole("button")).toHaveCount(0);
    for (const tab of others) {
      const accept = tab.quoteButton("愿意交换");
      await expect(accept).toBeInViewport({ ratio: 1 });
      if (tab.player().you.hand[want] > 0) await expect(accept).toBeEnabled();
      else await expect(accept).toBeDisabled();
      await expect(tab.quoteButton("暂不交换")).toBeEnabled();
    }
    const declined = await assertSubmitted(first, "respond-trade", () => first.quoteButton("暂不交换").tap());
    await sync(declined.version);
    await expect(waiting).not.toContainText(firstName);
    const reconsidered = await assertSubmitted(first, "respond-trade", () => first.quoteButton("再考虑一下").tap());
    await sync(reconsidered.version);
    await expect(waiting).toContainText(firstName);
    const firstBid = await assertSubmitted(first, "respond-trade", () => first.quoteButton("愿意交换").tap());
    await sync(firstBid.version);
    expect(chosen.player().you.marketOffer?.responses).toEqual({});
    await expect(first.page.locator(".quote-summary")).toContainText("已应约，等待对方确认成交");
    expect(await viewer.evaluate(() => window.scrollY)).toBe(0);
    await expect(host.button(`确认与${names[first.player().you.seatId]}成交`)).toBeVisible();

    const revised = await assertSubmitted(host, "offer-trade", async () => {
      await host.button("修改报价").click();
      await expect(host.button("更新全桌报价")).toBeDisabled();
      await host.button(`减少给出${RESOURCE_LABEL[extraGive]}`).click();
      await host.button("更新全桌报价").click();
    });
    await sync(revised.version);
    await expect(screenQuote.locator("dd").first()).toHaveText(RESOURCE_LABEL[give] + "×1");
    expect(first.player().you.marketOffer).toMatchObject({ id: listing.id, revision: listing.revision + 1, responses: {} });
    await expect(host.page.locator(".market-partners button")).toHaveCount(0);
    for (const tab of [first, chosen]) {
      const accepted = await assertSubmitted(tab, "respond-trade", () => tab.quoteButton("愿意交换").tap());
      await sync(accepted.version);
      expect(tab.player().you.marketOffer?.responses).toEqual({ [tab.player().you.seatId]: "accept" });
    }
    await host.button("2 人应约").click();
    await expect(host.page.locator(".market-partners button")).toHaveCount(2);
    await host.page.screenshot({ path: test.info().outputPath("phone-market-bidders.png") });
    expect(tabs.map(tab => tab.player().you.hand)).toEqual(before);

    const settled = await assertSubmitted(host, "confirm-trade", confirm);
    await sync(settled.version);
    expect(tabs.every(tab => !tab.player().you.marketOffer)).toBe(true);
    await expect(screenQuote).toHaveCount(0);
    await expect(viewer.locator(".quote-summary")).toHaveCount(0);
    await expect(viewer.locator(".pocket-resource b")).toHaveText(RESOURCES.map(resource => String(first.player().you.hand[resource])));
    await expect(chosen.page.locator(".pocket-resource b")).toHaveText(RESOURCES.map(resource => String(chosen.player().you.hand[resource])));
    for (const tab of tabs) {
      const seat = tab.player().you.seatId;
      const delta = tab === host ? 1 : tab === chosen ? -1 : 0;
      expect(tab.player().you.hand).toEqual({ ...before[seat], [want]: before[seat][want] + delta, [give]: before[seat][give] - delta });
    }
    await expect(chosen.page.locator(".market-receipt")).toContainText(names[0]);
    await expect(first.page.locator(".market-receipt")).toContainText(names[chosenId]);
    expect(table.view?.event).toMatchObject({ kind: "trade", seatId: 0, targetSeatId: chosenId });
  });

  await test.step("resolve simultaneous final confirmation and withdrawal exactly once", async () => {
    const reversed = await broadcast(host, want, give);
    await chosen.waitVersion(reversed.version);
    await showPanel(chosen, "新报价");
    const accepted = await assertSubmitted(chosen, "respond-trade", () => chosen.button("我愿意交换").click());
    await host.waitVersion(accepted.version);
    const waiting: (() => void)[] = [];
    function releaseTogether(forward: () => void) {
      waiting.push(forward);
      if (waiting.length === 2) waiting.forEach(send => send());
    }
    host.holdTradeResponse = releaseTogether;
    chosen.holdTradeResponse = releaseTogether;
    const [confirmed, withdrawn] = await Promise.all([
      submit(host, "confirm-trade", confirm),
      submit(chosen, "respond-trade", () => chosen.quoteButton("撤回应约").tap()),
    ]);
    const completed = [confirmed, withdrawn].filter(receipt => receipt.ok);
    expect(completed).toHaveLength(1);
    expect(completed[0].version).toBe(accepted.version + 1);
    expect([confirmed, withdrawn].find(receipt => !receipt.ok)).toMatchObject({ error: "trade-unavailable" });
    await sync(completed[0].version);
    expect(host.player().you.hand[want]).toBe(before[0][want] + (confirmed.ok ? 0 : 1));
    if (withdrawn.ok) {
      const canceled = await assertSubmitted(host, "respond-trade", () => host.button("撤回报价").click());
      await sync(canceled.version);
    }
  });
}

test("mobile market broadcasts to every seat and settles with the chosen bidder", async ({ browser, baseURL }) => {
  const origin = baseURL!;
  const room = await createTestTable(origin, { mapId: MAP.id }, 4);
  const peers = await openTablePeers(room);
  let version: number;
  try {
    const screen = peers.at(-1)!;
    while (screen.view.phase !== "action") {
      const turn = peers[screen.view.actor ?? 0];
      const action = openingAction(turn.view, MAP) ?? chooseAction(turn.view, new Set());
      const { receipt } = await turn.submit(action);
      expect(receipt.ok, receipt.error).toBe(true);
      await synchronized(peers, receipt.version);
    }
    version = screen.view.version;
  } finally {
    peers.forEach(peer => peer.close());
  }

  const tabs = await Promise.all([360, 390, 412, 430, 1120].map(width => openSeat(browser, origin, width)));
  try {
    await Promise.all(tabs.map(async (tab, i) => {
      const member = room.members[i];
      if (member) {
        const [name, value] = member.cookie.split("=");
        await tab.context.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: "Lax", secure: origin.startsWith("https:") }]);
      }
      await tab.page.goto(`/room/${room.roomCode}${member ? "" : "/screen"}`);
      await tab.waitVersion(version);
    }));
    await negotiate(tabs.slice(0, 4), tabs[4], tabs[0]);
    for (const tab of tabs) expect(tab.appErrors).toEqual([]);
  } finally {
    await Promise.all(tabs.map(tab => tab.context.close()));
  }
});

test("four mobile seats complete a real SVG game and recover a committed roll", async ({ browser, baseURL }) => {
  const tabs = await Promise.all([360, 390, 412, 430].map((width) => openSeat(browser, baseURL!, width)));
  const [host, friend] = tabs;
  const table = await openSeat(browser, baseURL!, 1120);
  const all = [...tabs, table];
  let roomURL = "";
  try {
    await host.page.clock.install();
    await test.step("create an invitation, fill four seats, and open the public screen", async () => {
      await host.page.goto("/");
      await host.page.getByLabel("昵称", { exact: true }).fill(NAMES[0]);
      await expect(host.page.getByRole("group", { name: "选择地图" }).getByRole("radio")).toHaveCount(8);
      await host.page.getByRole("radio", { name: /初禾原/ }).check();
      await host.button("创建房间").click();
      await expect(host.page.locator('[data-phase="lobby"]')).toBeVisible();
      roomURL = host.page.url();
      const invite = await host.page.getByLabel("邀请链接", { exact: true }).inputValue();
      const publicPath = await host.page.getByRole("link", { name: "打开公共屏", exact: true }).getAttribute("href");
      expect(invite).toContain("?invite=");
      const qr = host.page.getByRole("img", { name: "邀请二维码" });
      await expect(qr).toHaveAttribute("src", /^data:image\/png/);
      const png = PNG.sync.read(Buffer.from((await qr.getAttribute("src"))!.split(",")[1], "base64"));
      const scannedUrl = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data;
      expect(scannedUrl).toBe(invite);
      expect(publicPath).toBeTruthy();
      await table.page.goto(new URL(publicPath!, roomURL).href);
      for (const [index, tab] of tabs.entries()) {
        if (index === 0) continue;
        await tab.page.goto(scannedUrl!);
        await tab.page.getByLabel("昵称", { exact: true }).fill(NAMES[index]);
        await tab.button("入座").click();
        await expect(tab.page.locator('[data-phase="lobby"]')).toBeVisible();
      }
      await expect.poll(() => host.view?.seats.length, WAIT).toBe(4);
      await expect.poll(() => table.view?.seats.length, WAIT).toBe(4);
      expect(tabs.map((tab) => tab.player().you.seatId)).toEqual([0, 1, 2, 3]);
      expect(table.view?.viewer).toBe("public");
      expect(host.syncs[0].control.write).toBe(true);
      expect(table.syncs[0].control.write).toBe(false);
      expect(await host.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
      await assertSubmitted(host, "start", () => host.button("开始游戏").click());
    });

    await test.step("complete both setup passes on the phone boards", async () => {
      const modes = friend.page.getByRole("group", { name: "棋盘视图" });
      await modes.getByRole("button", { name: "3D", exact: true }).click();
      await expect(modes.getByRole("button", { name: "2D", exact: true })).toHaveAttribute("aria-pressed", "true");
      for (const [step, location] of MAP.checks.openingExample.entries()) {
        const actor = INDEX_ORDER[step];
        const tab = tabs[actor];
        await expect(tab.page.locator('[data-phase="setup-settlement"]')).toHaveAttribute("data-actor", String(actor));
        await assertSubmitted(tab, "place-settlement", () => pick(tab, "vertex", location.vertexId).click());
        const road = await assertSubmitted(tab, "place-road", () => pick(tab, "edge", location.roadEdgeId).click());
        await Promise.all(all.map((other) => other.waitVersion(road.version)));
      }
      expect(host.view?.phase).toBe("roll");
      expect(Object.keys(table.view!.buildings)).toHaveLength(8);
      expect(Object.keys(table.view!.roads)).toHaveLength(8);
      expect(table.view!.seats.map(({ score }) => score)).toEqual([2, 2, 2, 2]);
      const pause = await assertSubmitted(host, "pause", () => host.button("暂停对局").click());
      await table.waitVersion(pause.version);
      expect(table.view?.deadlineAt).toBeNull();
      expect(table.view?.pausedRemainingMs).toBeGreaterThan(0);
      const resume = await assertSubmitted(host, "resume", () => host.button("继续对局").click());
      await table.waitVersion(resume.version);
      expect(table.view?.deadlineAt).toBeGreaterThan(table.view!.serverNow);
    });

    await test.step("keep the dice operable during a scheduled heartbeat", async () => {
      host.holdNextPong = true;
      await host.page.clock.fastForward(18_000);
      await expect.poll(() => Boolean(host.releasePong), WAIT).toBe(true);
      await expect(host.page.locator("[data-connection]")).toHaveAttribute("data-connection", "ready");
      await showPanel(host, "骰盘");
      await expect(host.button("投骰")).toBeEnabled();
      host.releasePong!();
    });

    await test.step("lose the dice receipt after commit and reconcile the same command once", async () => {
      const before = host.player().version;
      host.dropNextRoll = true;
      const committed = await assertSubmitted(host, "roll", () => host.button("投骰").click());
      await table.waitVersion(committed.version);
      expect(committed.version).toBe(before + 1);
      expect(host.droppedRollId).toBe(committed.id);
      expect(host.syncs.at(-1)?.receipts).toContainEqual(committed);
      expect(host.view?.roll).toEqual(table.view?.roll);
      const roll = host.view!.roll!;
      const totals = host.player().seats.map(({ resourceCount }) => resourceCount);
      expect(totals).toEqual(table.view!.seats.map(({ resourceCount }) => resourceCount));
      expect(host.requests.filter((msg) => msg.id === committed.id)).toHaveLength(1);
      await expect(host.page.getByTestId("roll-total")).toContainText(String(roll.dice[0] + roll.dice[1]));

      await friend.waitVersion(committed.version);
      const beforeOffline = friend.syncs.length;
      const deadline = friend.view!.deadlineAt;
      await friend.context.setOffline(true);
      await expect(friend.page.locator("[data-connection]")).not.toHaveAttribute("data-connection", "ready");
      await friend.context.setOffline(false);
      await friend.page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await expect.poll(() => friend.syncs.length, WAIT).toBeGreaterThan(beforeOffline);
      await expect(friend.page.locator("[data-connection]")).toHaveAttribute("data-connection", "ready");
      expect(friend.view!.deadlineAt).toBe(deadline);
      expect(friend.view!.roll).toEqual(roll);
      expect(friend.player().you.seatId).toBe(1);
    });

    let traded = false;
    let cardRefreshed = false;
    const decisions = new Map<string, number>();
    const failures = new Set<string>();
    let activeTurn = 0;
    let actedThisTurn = 0;
    let hostOffline = false;
    let playedWithoutHost = false;
    await test.step("trade and build against the live Worker until a player reaches ten points", async () => {
      for (let index = 0; index < 1200; index++) {
        const current = table.view!;
        if (current.phase === "finished") break;
        if (current.turn !== activeTurn) {
          activeTurn = current.turn;
          actedThisTurn = 0;
          failures.clear();
        }
        if (current.turn > 220) throw new Error("No player reached the goal after 220 turns");
        let action: Action;
        let tab = tabs[current.actor!];
        if (current.phase === "discard") {
          const seatId = current.discarding[0];
          tab = tabs[seatId];
          await tab.waitVersion(current.version);
          const request = tab.player().you.actions.discard!;
          action = { type: "discard", requestId: request.id, cards: chooseDiscard(tab.player()) };
        } else {
          await tab.waitVersion(current.version);
          const view = tab.player();
          if (!traded && view.phase === "action" && view.actor === 0) {
            await negotiate(tabs, table, host);
            traded = true;
          }
          action = actedThisTurn > 15 && view.phase === "action" ? { type: "end-turn" } : chooseAction(tab.player(), failures);
        }
        const result = await useUI(tab, action);
        if (!result.ok) {
          if (action.type === "bank-trade" && result.error === "bank-unavailable") {
            failures.add(`${action.give}:${action.want}`);
            continue;
          }
          if (action.type === "play-development" && result.error === "bank-unavailable") {
            failures.add(action.cardId);
            continue;
          }
          throw new Error(`${action.type} in ${current.phase}: ${result.error}`);
        }
        actedThisTurn++;
        decisions.set(action.type, (decisions.get(action.type) ?? 0) + 1);
        await table.waitVersion(result.version);
        if (!playedWithoutHost && action.type === "end-turn" && tab === host) {
          hostOffline = true;
          await host.context.setOffline(true);
        }
        if (hostOffline && action.type === "roll" && tab !== host) {
          const syncCount = host.syncs.length;
          await host.context.setOffline(false);
          await expect.poll(() => host.syncs.length, WAIT).toBeGreaterThan(syncCount);
          await host.waitVersion(result.version);
          playedWithoutHost = true;
          hostOffline = false;
        }
        if (action.type === "buy-development" && !cardRefreshed) {
          const card = tab.player().you.development.at(-1)!;
          const cookieSeat = tab.player().you.seatId;
          const syncCount = tab.syncs.length;
          await tab.page.reload({ waitUntil: "domcontentloaded" });
          await expect.poll(() => tab.syncs.length, WAIT).toBeGreaterThan(syncCount);
          await tab.waitVersion(result.version);
          expect(tab.player().you.seatId).toBe(cookieSeat);
          expect(tab.player().you.development).toContainEqual(card);
          expect(JSON.stringify(table.view)).not.toContain(card.id);
          cardRefreshed = true;
        }
      }
    });
    const winner = table.view?.winner;
    expect(winner?.score).toBeGreaterThanOrEqual(10);
    expect(traded).toBe(true);
    expect(cardRefreshed).toBe(true);
    expect(playedWithoutHost).toBe(true);
    expect(decisions.get("place-road")).toBeGreaterThan(0);
    expect(decisions.get("upgrade-city")).toBeGreaterThan(0);
    expect(decisions.get("move-robber")).toBeGreaterThan(0);
    for (const tab of all) {
      await tab.waitVersion(table.view!.version);
      await expect(tab.page.getByTestId("winner")).toContainText(`${NAMES[winner!.seatId]} 获胜`);
      expect(tab.appErrors).toEqual([]);
    }
    expect(table.view!.seats.every(({ resourceCount }) => resourceCount >= 0)).toBe(true);
    const forbiddenKeys = ["you", "deck", "bank", "offers", "marketOffer", "discards", "lastTheft", "recoveryKey", "invite"];
    for (const key of forbiddenKeys) expect(Object.hasOwn(table.view!, key), key).toBe(false);
    for (const tab of tabs) expect(countCards(tab.player().you.hand)).toBe(tab.player().seats[tab.player().you.seatId].resourceCount);

    console.log("Live table", {
      turn: table.view!.turn, version: table.view!.version, winner,
      decisions: Object.fromEntries(decisions), largestFrameBytes: Math.max(...all.map((tab) => tab.maxViewBytes)),
      screens: all.length, widths: [360, 390, 412, 430, 1120], recoveredRoll: true,
    });
  } finally {
    await Promise.all(all.map((tab) => tab.context.close()));
  }
});

const PAIRED_TABLES = [
  { seatCount: 5, mapId: "twin-fields-30", partnerOffset: 3, offerLimit: 24 },
  { seatCount: 6, mapId: "salt-market-30", partnerOffset: 3, offerLimit: 24 },
  { seatCount: 7, mapId: "longwind-37", partnerOffset: 3, offerLimit: 40 },
  { seatCount: 8, mapId: "house_37_v1", partnerOffset: 4, offerLimit: 40 },
] as const;
const PAIRED_NAMES = [...NAMES, "小许", "小叶", "小吴", "小唐"];

function measureWaits(seatCount: SeatCount) {
  const startedAt = performance.now();
  const waitingSince: (number | null)[] = Array(seatCount).fill(null);
  const longest: number[] = Array(seatCount).fill(0);
  let openingAt: number | null = null;
  let finishedAt: number | null = null;
  let actor: SeatId | null = null;

  function endWait(seat: number, now: number) {
    const since = waitingSince[seat];
    if (since !== null) longest[seat] = Math.max(longest[seat], now - since);
    waitingSince[seat] = null;
  }

  return {
    observe(view: View) {
      if (view.phase === "lobby" || finishedAt !== null) return;
      const now = performance.now();
      if (openingAt === null) {
        openingAt = now;
        waitingSince.fill(now);
      }
      if (view.phase === "finished") {
        finishedAt = now;
        waitingSince.forEach((_, seat) => endWait(seat, now));
        return;
      }
      if (view.actor === actor) return;
      if (actor !== null) waitingSince[actor] = now;
      actor = view.actor;
      if (actor !== null) endWait(actor, now);
    },
    result() {
      if (openingAt === null || finishedAt === null) throw new Error("The screen did not observe opening and finish");
      const seconds = (milliseconds: number) => Math.round(milliseconds / 100) / 10;
      return {
        rehearsalSeconds: seconds(finishedAt - startedAt),
        gameSeconds: seconds(finishedAt - openingAt),
        longestWaitSeconds: longest.map(seconds),
      };
    },
  };
}

async function pick3D(tab: SeatBrowser, kind: "vertex" | "edge", id: string) {
  const spot = tab.page.locator(`.island-board3d [data-pick-kind="${kind}"][data-pick-id="${id}"]`);
  await spot.tap();
  const alternatives = tab.page.getByRole("group", { name: "选择落点", exact: true });
  if (await alternatives.isVisible()) {
    const index = Number(await spot.textContent());
    expect(index).toBeGreaterThan(0);
    await alternatives.getByRole("button").nth(index - 1).tap();
  }
}

async function checkQuote(tab: SeatBrowser, recipient: SeatBrowser, table: SeatBrowser, limit: number) {
  await recipient.waitVersion(tab.player().version);
  await openMarket(tab);
  await tab.button("增加索取木材").click();
  const wantWood = tab.page.getByRole("spinbutton", { name: "索取木材数量" });
  await expect(wantWood).toHaveAttribute("max", String(limit));
  await wantWood.fill(String(limit + 1));
  await expect(wantWood).toHaveValue(String(limit));
  await expect(tab.button("增加索取木材")).toBeDisabled();
  await wantWood.fill("0");
  const give = RESOURCES.find((resource) => tab.player().you.hand[resource] > 0)!;
  expect(give).toBeDefined();
  const want = RESOURCES.find((resource) => resource !== give && recipient.player().you.hand[resource] > 0)
    ?? RESOURCES.find((resource) => resource !== give)!;
  const offered = await broadcast(tab, give, want);
  await recipient.waitVersion(offered.version);
  await table.waitVersion(offered.version);
  const offer = recipient.player().you.marketOffer!;
  expect(offer).toMatchObject({ from: tab.player().you.seatId, give: { [give]: 1 }, want: { [want]: 1 } });
  expect(JSON.stringify(table.view)).not.toContain(offer.id);
  const canAccept = recipient.player().you.hand[want] > 0;
  if (!canAccept) {
    await showPanel(recipient, "新报价");
    await expect(recipient.button("我愿意交换")).toBeDisabled();
  }
  const response = await assertSubmitted(recipient, "respond-trade", () => recipient.quoteButton(canAccept ? "愿意交换" : "暂不交换").click());
  await tab.waitVersion(response.version);
  const target = recipient.player().you.seatId;
  const finished = canAccept
    ? await assertSubmitted(tab, "confirm-trade", () => tab.button(`确认与${recipient.player().seats[target].name}成交`).click())
    : await assertSubmitted(tab, "respond-trade", () => tab.button("撤回报价").click());
  await table.waitVersion(finished.version);
}

async function assertPartnerUI(tab: SeatBrowser, table: SeatBrowser, version: number) {
  await tab.waitVersion(version);
  await expect(tab.page.locator("main[data-phase]")).toHaveAttribute("data-turn-role", "partner");
  expect(tab.player().you.actions.canRoll).toBe(false);
  await showPanel(tab, "骰盘");
  const dice = tab.page.getByTestId("dice-control");
  await expect(dice).toBeVisible();
  await expect(dice.getByRole("button", { name: "投骰", exact: true }).and(dice.locator("button:enabled"))).toHaveCount(0);
  await expect(tab.page.locator("#table-market")).toHaveCount(0);
  await showPanel(tab, "回合操作");
  await expect(tab.button("银行交易")).toBeEnabled();
  await expect(tab.button("结束配对行动")).toBeEnabled();
  const partner = tab.player().you.seatId;
  await expect(table.page.locator('.turn-pair [data-current="true"]')).toHaveText(`配对行动 ${PAIRED_NAMES[partner]}`);
  await expect(table.page.locator(`.score-seat[data-seat="${partner}"]`)).toHaveAttribute("data-active", "true");
  await expect(tab.page.getByTestId("deadline")).toHaveAttribute("data-deadline-at", String(table.view!.deadlineAt));
  await expect(table.page.getByTestId("deadline")).toHaveAttribute("data-deadline-at", String(table.view!.deadlineAt));
}

test.describe("paired tables", () => {
  for (const { seatCount, mapId, partnerOffset, offerLimit } of PAIRED_TABLES) {
    test(`${seatCount} independent browser seats and a public screen play ${mapId} to victory`, async ({ browser, baseURL }) => {
      test.setTimeout(480_000);
      const map = templates.maps.find(({ id }) => id === mapId)!;
      const widths = Array.from({ length: seatCount }, (_, seat) => [360, 390, 412, 430][seat % 4]);
      const contexts: SeatBrowser[] = [];
      const modelBrowser = seatCount === 8 ? await browser.browserType().launch({
        channel: "chrome", executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      }) : null;
      try {
        const tabs = await Promise.all(widths.map(async (width, seat) => {
          const useModels = modelBrowser !== null && seat === 7;
          const tab = await openSeat(useModels ? modelBrowser : browser, baseURL!, width, { intercept: false, allowModels: useModels });
          contexts.push(tab);
          if (seatCount === 7 && seat === partnerOffset) {
            await tab.page.route("**/assets/IslandDice-*.js", (route) => route.abort());
          }
          return tab;
        }));
        const table = await openSeat(browser, baseURL!, 1120, { intercept: false });
        contexts.push(table);
        const host = tabs[0];
        const waits = measureWaits(seatCount);
        table.onView = waits.observe;
        let invite = "";
        let recoveryKey = "";
        let recovery = "";

        await test.step("create the selected table and fill it via the same invitation", async () => {
          await host.page.goto("/");
          await expect(host.page.getByRole("radio", { name: "4 人", exact: true })).toBeChecked();
          await host.page.getByRole("radio", { name: `${seatCount} 人`, exact: true }).check();
          await host.page.getByRole("radio", { name: map.name, exact: true }).check();
          await expect(host.page.getByRole("group", { name: "选择地图" }).getByRole("radio")).toHaveCount(8);
          if (seatCount >= 7) await expect(host.page.getByText("实验房规", { exact: true })).toBeVisible();
          await host.page.getByLabel("昵称", { exact: true }).fill(PAIRED_NAMES[0]);
          await host.button("创建房间").click();
          await expect(host.page.locator('main[data-phase="lobby"]')).toBeVisible();
          await expect(host.button("开始游戏")).toBeDisabled();
          await expect(host.page.getByText(`1 / ${seatCount} 人`, { exact: true })).toBeVisible();
          await expect(host.page.getByText(`${map.tiles.length} 格 · ${map.ports.length} 港`, { exact: true })).toBeVisible();
          await expect(host.page.getByRole("img", { name: "邀请二维码" })).toHaveAttribute("src", /^data:image\/png/);
          invite = await host.page.getByLabel("邀请链接", { exact: true }).inputValue();
          const screenLink = host.page.getByRole("link", { name: "打开公共屏" });
          await table.page.goto(new URL((await screenLink.getAttribute("href"))!, invite).href);

          for (const [seat, tab] of tabs.entries()) {
            if (seat === 0) continue;
            await tab.page.goto(invite);
            await tab.page.getByLabel("昵称", { exact: true }).fill(PAIRED_NAMES[seat]);
            await tab.button("入座").click();
            await expect(tab.page.locator('main[data-phase="lobby"]')).toBeVisible();
            expect(tab.player().you.seatId).toBe(seat);
          }
          await expect(table.page.getByText(`${seatCount} / ${seatCount} 人`, { exact: true })).toBeVisible();
          const scoreboard = table.page.getByRole("list", { name: "公开比分" });
          await expect(scoreboard.getByRole("listitem")).toHaveCount(seatCount);
          await expect(scoreboard.getByRole("img", { name: SEAT_STYLES[seatCount - 1].name })).toBeVisible();
          expect(table.view).toMatchObject({ seatCount, rulesId: map.rulesId, viewer: "public" });
          expect(table.syncs[0].control.write).toBe(false);
          expect(await host.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(widths[0]);

          if (seatCount === 8) {
            const partner = tabs[partnerOffset];
            await partner.page.getByText("保存恢复码", { exact: true }).click();
            recoveryKey = await partner.page.getByLabel("恢复码", { exact: true }).inputValue();
            expect(recoveryKey).not.toBe("");
          }
          await assertSubmitted(host, "start", () => host.button("开始游戏").click());
        });

        await test.step("each seat places a village and road in both snake passes", async () => {
          for (const [step, location] of map.checks.openingExample.slice(0, seatCount * 2).entries()) {
            const actor = step < seatCount ? step : seatCount * 2 - step - 1;
            const tab = tabs[actor];
            await expect(tab.page.locator('main[data-phase="setup-settlement"]')).toHaveAttribute("data-actor", String(actor));
            await expect(tab.page.getByText(`开局第 ${step < seatCount ? 1 : 2} 轮`, { exact: false })).toBeVisible();
            if (step === seatCount - 1) {
              await expect(tab.page.locator(".table-dock")).toHaveCSS("width", `${widths[actor]}px`);
              expect(await tab.page.evaluate(() => document.documentElement.scrollWidth)).toBe(widths[actor]);
            }
            expect(tab.player().you.actions.settlements).toContain(location.vertexId);
            const useModels = seatCount === 8 && step === 7;
            if (useModels) {
              const glb = tab.page.waitForResponse((response) => response.url().endsWith("/assets/island/glb/village.glb") && response.ok());
              await tab.page.getByRole("group", { name: "棋盘视图" }).getByRole("button", { name: "3D", exact: true }).tap();
              await glb;
              await expect(tab.page.locator(".island-board3d")).toHaveAttribute("data-status", "ready", { timeout: 25_000 });
              await expect(tab.page.locator(".island-board3d__mark--number")).toHaveCount(map.tiles.filter(({ number }) => number !== null).length);
            }
            await assertSubmitted(tab, "place-settlement", async () => {
              if (useModels) return pick3D(tab, "vertex", location.vertexId);
              if (seatCount === 8 && step === 8) {
                await tab.page.getByRole("button", { name: "选择路口", exact: true }).click();
                await tab.page.getByRole("button", { name: /查看全部/ }).tap();
                await tab.page.locator(`.candidate-list [data-choice-id="${location.vertexId}"]`).tap();
                return tab.page.getByRole("button", { name: "在此建村" }).tap();
              }
              return pick(tab, "vertex", location.vertexId).click();
            });
            const road = await assertSubmitted(tab, "place-road", () => useModels
              ? pick3D(tab, "edge", location.roadEdgeId)
              : pick(tab, "edge", location.roadEdgeId).click());
            await table.waitVersion(road.version);
            if (useModels) {
              const badges = tab.page.locator(`.island-board3d__mark--seat[data-seat-id="${actor}"]`);
              await expect(badges).toHaveCount(2);
              await expect(badges.first()).toHaveText(SEAT_STYLES[actor].symbol);
              const lost = await tab.page.locator(".island-board3d canvas").evaluate((canvas: HTMLCanvasElement) => {
                const extension = canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context");
                extension?.loseContext();
                return Boolean(extension);
              });
              expect(lost).toBe(true);
              await expect(tab.page.getByText("3D 棋盘暂不可用，已回到 2D。")).toBeVisible();
              await expect(tab.page.getByRole("group", { name: "棋盘视图" }).getByRole("button", { name: "2D" }))
                .toHaveAttribute("aria-pressed", "true");
            }
          }
          const opened = table.view!;
          expect(opened.phase).toBe("roll");
          expect(opened.seats.map(({ score }) => score)).toEqual(Array(seatCount).fill(2));
          for (const seat of opened.seats) {
            await expect(table.page.locator(`.island-svg [data-vertex-id][data-seat-id="${seat.id}"]`)).toHaveCount(2);
            await expect(table.page.locator(`.island-svg [data-edge-id][data-seat-id="${seat.id}"]`)).toHaveCount(2);
          }
          await expect(table.page.getByText(`主行动 ${PAIRED_NAMES[0]}`, { exact: true }).first()).toBeVisible();
          await expect(table.page.getByText(`配对行动 ${PAIRED_NAMES[partnerOffset]}`, { exact: true }).first()).toBeVisible();
        });

        let quoteChecked = false;
        let partnerChecked = false;
        let partnerBanked = false;
        let opportunity = "";
        let acted = 0;
        let bankUnavailable = 0;
        const denied = new Set<string>();
        const pairedOps = new Map<string, number>();
        await test.step("follow both actors and resolve live actions through victory", async () => {
          for (let index = 0; index < 1400; index++) {
            const current = table.view!;
            if (current.phase === "finished") break;
            if (current.turn > 200) throw new Error("No winner within 200 main turns");
            const primary = (current.turn - 1) % seatCount;
            const partner = (primary + partnerOffset) % seatCount;
            expect(current.primarySeatId).toBe(primary);
            expect(current.secondarySeatId).toBe(partner);
            expect(current.actor).toBe(current.turnRole === "primary" ? primary : partner);
            const key = `${current.turn}/${current.turnRole}`;
            if (key !== opportunity) {
              opportunity = key;
              acted = 0;
              denied.clear();
            }
            const actingSeat = current.phase === "discard" ? current.discarding[0] : current.actor!;
            let tab = tabs[actingSeat];
            await tab.waitVersion(current.version);

            if (!quoteChecked && current.phase === "action" && primary === 0 && current.turnRole === "primary") {
              await checkQuote(tab, tabs[seatCount - 1], table, offerLimit);
              quoteChecked = true;
            }
            if (!partnerChecked && current.phase === "action" && current.turnRole === "partner") {
              await assertPartnerUI(tab, table, current.version);
              expect(current.deadlineAt! - current.serverNow).toBeGreaterThan(seatCount >= 7 ? 42_000 : 85_000);
              expect(current.deadlineAt! - current.serverNow).toBeLessThanOrEqual(seatCount >= 7 ? 45_000 : 90_000);
              const before = tab.player();
              if (seatCount === 7) {
                await showPanel(tab, "骰盘");
                await expect(tab.page.locator(".simple-dice")).toBeVisible();
                await showPanel(tab, "回合操作");
                const count = tab.syncs.length;
                await tab.context.setOffline(true);
                await expect(tab.page.locator("main[data-connection]")).toHaveAttribute("data-connection", "reconnecting");
                await expect(tab.button("结束配对行动")).toBeDisabled();
                await tab.context.setOffline(false);
                await expect.poll(() => tab.syncs.length, WAIT).toBeGreaterThan(count);
                recovery = "same browser reconnect";
              }
              if (seatCount === 8) {
                const replacement = await openSeat(browser, baseURL!, widths[partner], { intercept: false });
                contexts.push(replacement);
                await replacement.page.goto(invite);
                await replacement.button("我有恢复码").click();
                await replacement.page.getByLabel("恢复码", { exact: true }).fill(recoveryKey);
                await replacement.button("恢复席位").click();
                await replacement.waitVersion(before.version);
                await expect(tab.page.getByRole("heading", { name: "恢复原席" })).toBeVisible();
                await tab.context.close();
                tab = replacement;
                tabs[partner] = replacement;
                recovery = "one-time code on a new browser";
              }
              await assertPartnerUI(tab, table, current.version);
              expect(tab.player()).toMatchObject({
                phaseId: before.phaseId,
                deadlineAt: before.deadlineAt,
                turn: before.turn,
                you: { seatId: before.you.seatId, hand: before.you.hand, development: before.you.development },
              });
              partnerChecked = true;
            }

            const view = tab.player();
            const action: Action = current.phase === "discard"
              ? { type: "discard", requestId: view.you.actions.discard!.id, cards: chooseDiscard(view) }
              : acted > 16 && view.phase === "action" ? { type: "end-turn" }
                : (!partnerBanked && choosePartnerBankTrade(view, denied)) || chooseAction(view, denied);
            const result = await useUI(tab, action);
            if (!result.ok) {
              if (result.error === "bank-unavailable" && (action.type === "bank-trade" || action.type === "play-development")) {
                denied.add(action.type === "bank-trade" ? `${action.give}:${action.want}` : action.cardId);
                bankUnavailable++;
                continue;
              }
              throw new Error(`${action.type} in turn ${current.turn} (${current.turnRole}/${current.phase}): ${result.error}`);
            }
            acted++;
            await table.waitVersion(result.version);
            const next = table.view!;
            if (current.turnRole === "partner") {
              pairedOps.set(action.type, (pairedOps.get(action.type) ?? 0) + 1);
              if (action.type === "bank-trade") partnerBanked = true;
            }
            if (action.type === "end-turn" && next.phase !== "finished") {
              if (current.turnRole === "primary") {
                expect(next).toMatchObject({ turn: current.turn, actor: partner, turnRole: "partner", phase: "action" });
                expect(next.roll).toEqual(current.roll);
              } else {
                expect(next).toMatchObject({ turn: current.turn + 1, actor: (primary + 1) % seatCount, turnRole: "primary", phase: "roll" });
              }
            }
          }
        });

        const final = table.view!;
        expect(final.winner?.score).toBeGreaterThanOrEqual(10);
        expect(quoteChecked).toBe(true);
        expect(partnerChecked).toBe(true);
        expect(partnerBanked).toBe(true);
        if (seatCount >= 7) expect(recovery).not.toBe("");
        for (const tab of [...tabs, table]) {
          await tab.waitVersion(final.version);
          await expect(tab.page.getByTestId("winner")).toContainText(`${PAIRED_NAMES[final.winner!.seatId]} 获胜`);
          expect(tab.appErrors).toEqual([]);
        }
        expect(table.view).not.toHaveProperty("you");
        await expect(table.page.getByRole("region", { name: "我的资源" })).toHaveCount(0);
        const commands = contexts.flatMap((tab) => tab.requests.map(({ id }) => tab.replies.get(id)));
        const statistics = {
          seatCount, map: map.name, mainTurns: final.turn,
          acceptedOperations: commands.filter((receipt) => receipt?.ok).length,
          commandAttempts: commands.length,
          largestFrameBytes: Math.max(...contexts.map((tab) => tab.maxViewBytes)),
          pairedActions: Object.fromEntries(pairedOps), bankUnavailable, winner: final.winner,
          winnerRole: final.turnRole, recovery, ...waits.result(),
        };
        console.log("Paired live table", JSON.stringify(statistics));
        await test.info().attach("rehearsal", { body: JSON.stringify(statistics, null, 2), contentType: "application/json" });
      } finally {
        await Promise.all(contexts.map((tab) => tab.context.close()));
        await modelBrowser?.close();
      }
    });
  }
});
