import { expect, test } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";

const table = (page: Page) => page.getByTestId("number-cove-table");

async function submit(page: Page, value: number) {
  const pick = table(page).getByRole("button", { name: String(value), exact: true });
  await pick.click();
  await expect(pick).toHaveAttribute("aria-pressed", "true");
  await table(page).getByRole("button", { name: `提交 ${value}`, exact: true }).click();
}

test("four mobile players select, pause, reload, and reveal scores on the number cove public screen", async ({ browser, page, baseURL }) => {
  const viewport = { width: 360, height: 780 };
  await page.setViewportSize(viewport);
  await page.goto("/");
  await page.getByRole("radio", { name: "Number Cove", exact: true }).check();
  await page.getByLabel("昵称", { exact: true }).fill("房主");
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  await page.locator(".room-menu > summary").click();
  const invite = await page.getByLabel("邀请链接").inputValue();
  await page.locator(".room-menu > summary").click();
  const screenPath = await page.getByRole("link", { name: "打开公共屏" }).getAttribute("href");
  const players = [page];
  const contexts: BrowserContext[] = [];
  const screen = await page.context().newPage();
  try {
    await screen.goto(new URL(screenPath!, baseURL).href);
    for (const name of ["青帆", "芦苇", "白砂"]) {
      const context = await browser.newContext({ baseURL, viewport });
      contexts.push(context);
      const guest = await context.newPage();
      await guest.goto(invite);
      await guest.getByLabel("昵称", { exact: true }).fill(name);
      await guest.getByRole("button", { name: "入座", exact: true }).click();
      await expect(table(guest).getByRole("heading", { name: "Number Cove", exact: true })).toBeVisible();
      players.push(guest);
    }

    await table(page).getByRole("button", { name: "开始游戏", exact: true }).click();
    await expect(table(screen).getByText("等待揭晓", { exact: true })).toBeVisible();
    const zero = table(page).getByRole("button", { name: "0", exact: true });
    await zero.focus();
    await zero.press("Space");
    await expect(zero).toHaveAttribute("aria-pressed", "true");
    await table(page).getByRole("button", { name: "提交 0", exact: true }).click();
    await expect(table(page).getByRole("region", { name: "我的提交" })).toContainText("已提交 0");
    await expect(table(screen).getByText(/1 \/ 4 人已提交/)).toBeVisible();
    await expect(table(screen).getByRole("region", { name: "我的提交" })).toHaveCount(0);
    await expect(table(screen).getByRole("heading", { name: "每轮结果" })).toHaveCount(0);

    await table(page).getByRole("button", { name: "暂停对局", exact: true }).click();
    await expect(table(screen).getByText("对局暂停", { exact: true })).toBeVisible();
    await expect(table(players[1]).getByRole("button", { name: "4", exact: true })).toBeDisabled();
    await page.reload();
    await expect(table(page).getByRole("region", { name: "我的提交" })).toContainText("已提交 0");
    await table(page).getByRole("button", { name: "继续对局", exact: true }).click();

    await Promise.all([submit(players[1], 4), submit(players[2], 6), submit(players[3], 10)]);
    await expect(table(screen).getByText(/第 2 \/ 3 轮/)).toBeVisible();
    await expect(table(screen).getByRole("heading", { name: "第 1 轮 平均数 5" })).toBeVisible();
    await Promise.all([4, 7, 5, 2].map((value, index) => submit(players[index], value)));
    await expect(table(screen).getByText(/第 3 \/ 3 轮/)).toBeVisible();
    await Promise.all([0, 5, 5, 10].map((value, index) => submit(players[index], value)));
    await expect(table(screen).getByText("芦苇获胜，3 分", { exact: true })).toBeVisible();
    await expect(table(page).getByText("芦苇获胜，3 分", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await screen.close();
  }
});
