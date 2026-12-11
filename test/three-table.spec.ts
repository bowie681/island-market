import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import templates from "../island-maps.json" with { type: "json" };

test.use({ launchOptions: {
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
} });

test("a 3D seat builds on Twin Ridges and drag-rolls the same dice seen on three SVG seats", async ({ browser, baseURL }) => {
  const map = templates.maps.find(candidate => candidate.name === "双岭隘口")!;
  const contexts = await Promise.all([0, 1, 2, 3].map(i => browser.newContext({
    baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    reducedMotion: i === 0 ? "no-preference" : "reduce",
  })));
  const pages = await Promise.all(contexts.map(context => context.newPage()));
  const host = pages[0];
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  const names = ["山岬", "白帆", "松林", "红陶"];
  try {
    let url = baseURL!;
    for (const [seat, page] of pages.entries()) {
      await page.goto(url);
      await page.getByLabel("昵称", { exact: true }).fill(names[seat]);
      if (seat === 0) await page.getByRole("radio", { name: map.name, exact: true }).check();
      await button(page, seat === 0 ? "创建房间" : "入座").tap();
      await expect(page.locator('[data-phase="lobby"]')).toBeVisible();
      if (seat === 0) url = await page.getByLabel("邀请链接", { exact: true }).inputValue();
    }
    await button(host, "开始游戏").tap();
    await host.getByRole("group", { name: "棋盘视图" }).getByRole("button", { name: "3D", exact: true }).tap();
    await expect(host.locator(".island-board3d")).toHaveAttribute("data-status", "ready", { timeout: 25000 });
    const order = [0, 1, 2, 3, 3, 2, 1, 0];
    for (const [step, spot] of map.checks.openingExample.entries()) {
      const seat = order[step];
      const page = pages[seat];
      for (const [kind, id, phase] of [
        ["vertex", spot.vertexId, "setup-settlement"], ["edge", spot.roadEdgeId, "setup-road"],
      ]) {
        await test.step(`step ${step + 1}, seat ${seat + 1}, ${kind}`, async () => {
          const table = page.locator("[data-phase]");
          await expect(table).toHaveAttribute("data-phase", phase);
          await expect(table).toHaveAttribute("data-actor", String(seat));
          const version = await table.getAttribute("data-version");
          if (seat === 0) {
            const option = page.locator(`[data-pick-kind="${kind}"][data-pick-id="${id}"]`);
            await expect(option).toBeVisible();
            await option.tap();
            const alternatives = page.getByRole("group", { name: "选择落点", exact: true });
            if (await alternatives.isVisible()) {
              const number = Number(await option.textContent());
              expect(number).toBeGreaterThan(0);
              await alternatives.getByRole("button").nth(number - 1).tap();
            }
          } else {
            await page.locator(`[data-${kind}-id="${id}"][data-pickable="true"]`).click();
          }
          await expect(table).not.toHaveAttribute("data-version", version!);
        });
      }
    }
    await expect(host.locator("[data-phase]")).toHaveAttribute("data-phase", "roll");
    await expect(host.locator(".island-board3d__mark--seat")).toHaveCount(16);
    await expect(host.locator(".island-dice")).toHaveAttribute("data-view", "3d");
    await button(host, "骰盘").tap();
    const pad = button(host, "投骰");
    await expect(pad).toBeInViewport({ ratio: 1 });
    const rect = (await pad.boundingBox())!;
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const cdp = await contexts[0].newCDPSession(host);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 34, y: y - 18 }] });
    await expect(pad).toHaveAttribute("data-pressed", "true");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const dice = host.locator(".island-dice");
    await expect(dice).not.toHaveAttribute("data-roll-id", "");
    await expect(host.getByTestId("roll-total")).toHaveText("滚动中");
    const rollId = (await dice.getAttribute("data-roll-id"))!;
    await expect(dice).toHaveAttribute("data-motion", "rest");
    const total = await host.getByTestId("roll-total").innerText();
    for (const page of pages.slice(1)) {
      await expect(page.locator(".island-dice")).toHaveAttribute("data-roll-id", rollId);
      await button(page, "骰盘").tap();
      expect(await page.getByTestId("roll-total").innerText()).toBe(total);
    }
    await host.reload();
    await expect(host.locator(".island-dice")).toHaveAttribute("data-roll-id", rollId);
    await expect(host.locator(".island-dice")).toHaveAttribute("data-motion", "rest");
    await button(host, "骰盘").tap();
    expect(await host.getByTestId("roll-total").innerText()).toBe(total);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});
