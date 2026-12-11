import { expect, test } from "@playwright/test";
import { startSample, endSample, saveSamples } from "./practice-metrics";
import { geometry, mapsForSeats } from "../src/shared/maps";
import { RESOURCE_LABEL, RESOURCES } from "../src/shared/model";
import type { PlayerView } from "../src/shared/model";

for (const mobile of [false, true]) {
  test.describe(mobile ? "phone practice" : "desktop practice", () => {
    test.use({ actionTimeout: 12000, viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 850 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: mobile ? "no-preference" : "reduce" });
    test("one page plays a full rotation, pauses the computers and restores the table", async ({ page, context }, info) => {
      const samples: Record<string, Awaited<ReturnType<typeof endSample>>> = {};
      const errors: string[] = [];
      const rolls: string[] = [];
      let view: PlayerView | undefined;
      page.on("pageerror", error => errors.push(error.message));
      page.on("websocket", ws => {
        ws.on("framereceived", ({ payload }) => {
          if (typeof payload !== "string" || payload[0] !== "{") return;
          const next = JSON.parse(payload).view as PlayerView | undefined;
          if (next?.viewer === "player") view = next;
        });
        ws.on("framesent", ({ payload }) => {
          if (typeof payload === "string" && payload.startsWith("{") && JSON.parse(payload).action?.type === "roll") rolls.push(payload);
        });
      });
      await page.addInitScript(() => localStorage.setItem("island.dice.flat", "1"));
      await page.goto("/");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await page.getByRole("radio", { name: "月环潟湖", exact: true }).check();
      await button("单人试玩").click();
      const table = page.locator("main[data-phase]");
      const turn = async (phase: string, actor: string) => {
        await expect(table).toHaveAttribute("data-phase", phase, { timeout: 30000 });
        await expect(table).toHaveAttribute("data-actor", actor, { timeout: 30000 });
      };
      await turn("setup-settlement", "0");
      await expect(page.getByRole("heading", { name: "月环潟湖" })).toBeVisible();
      expect(await page.locator(".score-name").allTextContents()).toEqual(["岛主", "电脑·白帆", "电脑·青松", "电脑·赤陶"]);
      if (mobile) await startSample(page, ".island-svg--zoomed");
      await button("放大棋盘").click();
      if (mobile) {
        await expect(page.locator(".island-svg--zoomed")).toBeVisible();
        await page.waitForTimeout(180);
        await button("缩小棋盘").click();
        await button("放大棋盘").click();
        samples.zoom = await endSample(page);
      }
      const choice = (kind: string) => page.locator('[data-' + kind + '-id][data-pickable="true"]');
      // Pick near the middle so it remains inside the zoomed view box.
      await choice("vertex").nth(Math.floor(await choice("vertex").count() / 2)).click();
      await turn("setup-road", "0");
      await choice("edge").first().click();
      await button("暂停对局").click();
      await expect(button("继续对局")).toBeVisible();
      const paused = await table.getAttribute("data-version");
      await page.reload();
      await expect(button("继续对局")).toBeVisible();
      await page.waitForTimeout(1400);
      expect(await table.getAttribute("data-version")).toBe(paused);
      if (mobile) await startSample(page);
      await button("继续对局").click();
      await turn("setup-settlement", "0");
      if (mobile) samples.computerPlacements = await endSample(page);
      const map = mapsForSeats(4).find(map => map.id === view!.mapId)!;
      const board = geometry(map);
      const vertex = view!.you.actions.settlements.find(id =>
        board.vertices.get(id)!.tiles.some(tile => board.tiles.get(tile)!.terrain !== "desert"))!;
      const positions = page.getByRole("dialog", { name: "可选位置" });
      if (mobile) {
        await button("查看公开比分").tap();
        const scores = page.getByRole("dialog", { name: "公开比分" });
        await expect(scores.locator(".score-seat")).toHaveCount(4);
        await expect(page.getByRole("timer")).toBeVisible();
        await button("选择路口").tap();
        await expect(positions).toBeInViewport({ ratio: 1 });
        await expect(positions.locator("[data-choice-id]")).toHaveCount(3);
        await positions.locator("[data-choice-id]").first().tap();
        await expect(positions.getByRole("button", { name: "在此建村" })).toBeVisible();
        await button("重新选择").tap();
        await button("关闭弹窗").tap();
        await expect(positions).toBeHidden();
        await button("选择路口").tap();
        await positions.getByRole("button", { name: /查看全部/ }).tap();
        await expect(positions.locator("[data-choice-id]")).toHaveCount(view!.you.actions.settlements.length);
        await positions.locator(`[data-choice-id="${vertex}"]`).tap();
        await expect(table).toHaveAttribute("data-phase", "setup-settlement");
        await button("在此建村").tap();
        await expect(positions).toBeHidden();
      } else await page.locator('[data-vertex-id="' + vertex + '"][data-pickable="true"]').click();
      await turn("setup-road", "0");
      if (mobile) {
        await button("选择道路").tap();
        await positions.locator("[data-choice-id]").first().tap();
        await expect(positions).toBeHidden();
      } else await choice("edge").first().click();
      await turn("roll", "0");
      const pad = button("投骰");
      const dice = page.locator(".island-dice");
      if (mobile) {
        await expect(dice).toBeHidden();
        await button("骰盘").tap();
        await expect(page.getByRole("dialog", { name: "骰盘" })).toBeInViewport({ ratio: 1 });
      }
      await expect(dice).toBeVisible();
      await expect(pad).toBeInViewport();
      if (mobile) {
        const box = (await pad.boundingBox())!;
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        const cdp = await context.newCDPSession(page);
        await startSample(page, '.island-dice__pad[data-pressed="true"]');
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 28, y: y - 36 }] });
        await expect(pad).toHaveAttribute("data-pressed", "true");
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(dice).toHaveAttribute("data-motion", "rolling");
        await expect(page.getByTestId("roll-total")).toHaveText("滚动中");
        await expect(dice.getByRole("status")).toHaveText("正在投骰…");
        await cdp.detach();
      } else await pad.press("Enter");
      await expect(page.getByTestId("roll-total")).toHaveText(/^\d+点$/);
      if (mobile) {
        samples.dice = await endSample(page);
        expect(samples.dice.inputToFrameMs).toBeDefined();
        expect(samples.zoom.inputToFrameMs).toBeDefined();
        await saveSamples(info, page, samples);
      }
      expect(rolls).toHaveLength(1);
      const roll = view!.roll!;
      expect(await page.getByTestId("roll-total").innerText()).toContain(String(roll.dice[0] + roll.dice[1]));
      await page.reload();
      await expect(dice).toHaveAttribute("data-roll-id", roll.id);
      await expect(dice).toHaveAttribute("data-motion", "rest");
      if (view!.phase === "robber") {
        await choice("tile").first().click();
        await expect.poll(() => view!.phase).not.toBe("robber");
        if (view!.phase === "steal") await page.locator("[data-steal-seat-id]").first().click();
      }
      const give = RESOURCES.find(resource => view!.you.hand[resource] > 0)!;
      const want = RESOURCES.find(resource => resource !== give)!;
      const dialog = page.getByRole("dialog");
      const boardPanel = page.locator("#table-board");
      const position = () => boardPanel.evaluate(el => [scrollY, el.getBoundingClientRect().top, el.querySelector("svg.island-svg")?.getAttribute("viewBox")]);
      const original = await position();
      if (mobile) {
        await button("手牌").tap();
        await expect(dialog.getByRole("heading", { name: "我的手牌" })).toBeVisible();
        await expect(dialog.locator(".hand-card")).toHaveCount(5);
        await button("关闭弹窗").tap();
        await expect(dialog).toBeHidden();
        await button("集市").tap();
        await expect(dialog).toHaveAccessibleName("全桌集市");
        await expect(page.locator("details#table-market")).toHaveJSProperty("open", true);
      } else await page.locator("details#table-market summary").click();
      await button("增加给出" + RESOURCE_LABEL[give]).click();
      await button("增加索取" + RESOURCE_LABEL[want]).click();
      await button("增加索取" + RESOURCE_LABEL[want]).click();
      if (mobile) {
        await expect(button("向全桌报价")).toBeInViewport({ ratio: 1 });
        await button("回合操作").tap();
        await expect(dialog.getByRole("button", { name: "结束回合" })).toBeVisible();
        await button("棋盘").tap();
        await expect(dialog).toBeHidden();
        await button("手牌").tap();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await button("骰盘").tap();
        await page.locator(".table-scrim").tap({ position: { x: 5, y: 10 } });
        await expect(dialog).toBeHidden();
        expect(await position()).toEqual(original);
        await button("集市").tap();
        await expect(page.getByLabel("索取" + RESOURCE_LABEL[want] + "数量")).toHaveValue("2");
      }
      await button("向全桌报价").click();
      await expect(page.getByText("全桌暂不交换，可修改报价", { exact: true })).toBeVisible();
      await button("撤回报价").click();
      if (mobile) await button("回合操作").tap();
      await button("结束回合").click();
      if (mobile) await expect(page.getByRole("dialog", { name: "回合操作" })).toBeHidden();
      // Human discards may also be requested during another seat's roll.
      await expect(async () => {
        if (view?.you.actions.discard) {
          let left = view.you.actions.discard.count;
          for (const key of RESOURCES) {
            const take = Math.min(left, view.you.hand[key]);
            if (take) await page.getByLabel("弃牌" + RESOURCE_LABEL[key] + "数量").fill(String(take));
            left -= take;
          }
          await button("确认弃牌").click();
        }
        expect(view?.actor).toBe(0);
        expect(view?.turn).toBe(5);
        expect(view?.phase).toBe("roll");
      }).toPass({ timeout: 45000 });
      await expect(mobile ? button("掷骰子") : pad).toBeEnabled();
      if (mobile) {
        // Quick roll works with the tray closed and keeps the board in place.
        await page.evaluate(() => window.scrollTo(0, 0));
        const boardScroll = await page.evaluate(() => scrollY);
        await button("掷骰子").tap();
        const floatingDice = page.locator(".table-throw");
        await expect(floatingDice).toBeInViewport();
        await expect(floatingDice).toHaveAttribute("data-phase-dice", "rolling");
        await expect(floatingDice.locator(".throw-cube")).toHaveCount(2);
        await expect(floatingDice).toHaveAttribute("data-phase-dice", "landed");
        const [left, right] = view!.roll!.dice;
        await expect(floatingDice).toHaveText(`${left} + ${right} = ${left + right}`);
        expect(await page.evaluate(() => scrollY)).toBe(boardScroll);
        await expect(floatingDice).toHaveCount(0);
        await expect.poll(() => view?.roll?.turn).toBe(5);
        await expect(page.getByTestId("roll-total")).toHaveText(/^\d+点$/);
        expect(rolls).toHaveLength(2);
        expect(new Set(rolls.map(raw => JSON.parse(raw).id)).size).toBe(2);
      }
      expect(context.pages()).toHaveLength(1);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(mobile ? 390 : 1280);
    });
  });
}
