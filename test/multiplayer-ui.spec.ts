import { expect, test } from "@playwright/test";

test("phone map inspection preserves the choice and returning home keeps the same practice seat", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await button("下一张地图").click();
  await button("放大地图并查看介绍").click();
  const preview = page.getByRole("dialog", { name: "白帆商港" });
  await preview.getByRole("button", { name: "放大棋盘" }).click();
  await expect(preview.locator(".island-svg--zoomed")).toBeVisible();
  await button("关闭").click();
  await expect(page.getByRole("radio", { name: "白帆商港" })).toBeChecked();
  await button("单人试玩").click();
  const board = page.locator("#table-board").getByRole("heading", { name: "白帆商港", exact: true });
  await expect(board).toBeVisible();
  const room = page.url();
  await page.getByRole("link", { name: "Island Market home" }).click();
  await page.getByRole("link", { name: "返回牌桌" }).click();
  await expect(page).toHaveURL(room);
  await expect(board).toBeVisible();
  await expect(page.locator(".score-seat").filter({ hasText: "岛主" }).locator(".self-tag")).toBeVisible();
});

test("the homepage offers eight island maps for each seat count", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const games = page.getByRole("group", { name: "选择游戏" });
  const seats = page.getByRole("group", { name: "独立席位" });
  const maps = page.getByRole("group", { name: "选择地图" });
  const chooseSeats = (count: number) => seats.getByRole("radio", { name: `${count} 人`, exact: true });

  await expect(games.getByRole("radio", { name: "Island Market" })).toBeChecked();
  await expect(chooseSeats(4)).toBeChecked();
  await expect(seats.getByRole("radio")).toHaveCount(5);
  await expect(maps.getByRole("radio", { name: "初禾原" })).toBeChecked();
  const newMaps = ["月环潟湖", "风钩海湾", "双岬海角", "星芒浅滩", "长潮水道"];

  for (const [count, names] of [
    [4, ["初禾原", "白帆商港", "双岭隘口"]],
    [5, ["双湾田野", "盐风商埠", "新月矿湾"]],
    [6, ["双湾田野", "盐风商埠", "新月矿湾"]],
    [7, ["环岛集市", "镜湖商岸", "长风走廊"]],
    [8, ["环岛集市", "镜湖商岸", "长风走廊"]],
  ] as const) {
    await chooseSeats(count).check();
    await expect(maps.getByRole("radio")).toHaveCount(8);
    for (const name of [...names, ...newMaps]) await expect(maps.getByRole("radio", { name, exact: true })).toBeVisible();
    await maps.getByRole("radio", { name: "月环潟湖", exact: true }).check();
    await expect(page.getByRole("group", { name: "月环潟湖棋盘", exact: true })).toBeVisible();
    await maps.getByRole("radio", { name: names[2], exact: true }).check();
    await expect(maps.getByRole("radio", { name: names[2], exact: true })).toBeChecked();
    await expect(page.getByText("实验房规", { exact: true })).toHaveCount(count >= 7 ? 1 : 0);
  }
  await games.getByRole("radio", { name: "Number Cove" }).check();
  await expect(maps).toHaveCount(0);
  await expect(chooseSeats(8)).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await games.getByRole("radio", { name: "Island Market" }).check();
  await expect(maps.getByRole("radio", { name: "长风走廊" })).toBeChecked();
});

test("number-cove uses the same room links outside its game component", async ({ browser, context, page, baseURL }) => {
  await page.goto("/");
  await page.getByRole("radio", { name: "Number Cove", exact: true }).check();
  await page.getByRole("radio", { name: "8 人", exact: true }).check();
  await page.getByLabel("昵称", { exact: true }).fill("芦苇");
  const creation = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/rooms");
  await page.getByRole("button", { name: "创建房间", exact: true }).click();
  expect((await creation).postDataJSON()).toEqual({ name: "芦苇", gameKind: "number-cove", seatCount: 8 });
  await expect(page.getByRole("link", { name: "Island Market home" })).toBeVisible();
  const game = page.getByTestId("number-cove-table");
  await expect(game.getByRole("heading", { name: "Number Cove", exact: true })).toBeVisible();
  await expect(game.getByText(/1 \/ 8 人入座/)).toBeVisible();
  await expect(game.getByRole("button", { name: "开始游戏" })).toBeDisabled();
  await page.locator(".room-menu > summary").click();
  await expect(page.getByRole("img", { name: "邀请二维码" })).toHaveAttribute("src", /^data:image\/png/);
  const invitation = await page.getByLabel("邀请链接").inputValue();
  await page.getByText("保存恢复码", { exact: true }).click();
  await expect(page.getByLabel("恢复码")).not.toHaveValue("");
  const screenPath = await page.getByRole("link", { name: "打开公共屏" }).getAttribute("href");
  const screen = await context.newPage();
  await screen.goto(new URL(screenPath!, baseURL!).href);
  await expect(screen.getByTestId("number-cove-table").getByText(/1 \/ 8 人入座/)).toBeVisible();
  await expect(screen.getByRole("button", { name: "开始游戏" })).toHaveCount(0);
  await expect(screen.getByLabel("邀请链接")).toHaveCount(0);

  const guest = await browser.newContext({ baseURL });
  try {
    const friend = await guest.newPage();
    await friend.goto(invitation);
    await friend.getByLabel("昵称", { exact: true }).fill("海沙");
    await friend.getByRole("button", { name: "入座", exact: true }).click();
    await expect(friend.getByTestId("number-cove-table").getByText(/2 \/ 8 人入座/)).toBeVisible();
    await expect(screen.getByTestId("number-cove-table").getByText(/2 \/ 8 人入座/)).toBeVisible();
  } finally {
    await guest.close();
  }
});
