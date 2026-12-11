# Island Market · 海岛集市

4–8 人用各自的手机扫码入座，各看自己的手牌。电视或平板可以打开公共棋盘。

[在线试玩](https://island-market.diaochenhao.workers.dev/) · [本地启动](#本地启动) · [English](README.md)

## 单人试玩

打开在线试玩或本地首页，点「单人试玩」即可开局。默认使用四人地图，也可以先换地图。昵称可留空。三名电脑会自己选点、建造、交易和投骰。房主可以暂停，再次打开同一房间链接会恢复进度。

桌面可以用鼠标拖动骰子，手机可按住骰子滑动并松手，或点「摇手机投骰」后摇动手机。骰子停稳后显示点数和本次产出。手机的运动传感器通常需要 HTTPS 和浏览器授权。

## 在线试玩

1. 打开[在线牌桌](https://island-market.diaochenhao.workers.dev/)，选择游戏和人数，输入昵称，再点「创建房间」。
2. 让每位玩家用自己的手机扫描邀请二维码。满员后，房主点「开始游戏」。
3. 要用电视显示棋盘，在房间菜单打开「公共屏」。玩家仍在自己手机上操作。

![四人单人试玩大厅，当前选中月环潟湖](docs/practice-lobby.webp)

## 自动验收

`npm test` 验证游戏规则，并让电脑在八张四人地图上各完成一局。`npm run test:practice` 启动临时本地房间，用桌面与触屏浏览器测试单人试玩。如需使用手机真机核对摇动与落地音效，请参见下方「在 iPhone 上试玩本地版本」。如果本机已有 Chromium，可把 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 设为可执行文件路径，也可安装 Google Chrome。

手机视口测试将缩放、连续落子和投骰的帧间隔 P95、超过 50 毫秒的帧数以及输入到首次反馈帧的时延写入 `test-results/local` 的 JSON 附件。在同一台设备、同一浏览器下，把 `ISLAND_PERF_BASELINE` 指向上一版本同项测试的 JSON 可进行回归对比。

## 本地启动

安装 Git 和 Node.js 26（含 npm）。本地房间使用独立的 SQLite 存储，无需 Cloudflare 账号。

```sh
git clone https://github.com/calvindiao/island-market.git
cd island-market
npm ci
npm run dev
```

打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)。一台电脑测试多席时，每席用独立的浏览器配置文件。同一配置中的普通标签页共享席位。手机可以用自己的 HTTPS 部署，也可以按下面的方法连接本地电脑。

### 在 iPhone 上试玩本地版本

让 iPhone 和电脑连接同一个 Wi-Fi。已有 HTTPS 部署时，直接用 Safari 打开部署地址即可。要在本地使用运动传感器，可以在电脑上用 mkcert 为本机的局域网 IP 签发证书。以下以 `192.168.1.23` 为例，请换成自己的电脑 IP。

```sh
mkdir -p .wrangler/phone
mkcert -cert-file .wrangler/phone/server.pem -key-file .wrangler/phone/server-key.pem 192.168.1.23
npm run build
npx wrangler dev --local --ip 0.0.0.0 --port 8788 --local-protocol https --https-cert-path .wrangler/phone/server.pem --https-key-path .wrangler/phone/server-key.pem
```

用 `mkcert -CAROOT` 找到证书目录，把自己的公开根证书 `rootCA.pem` 作为 `.cer` 文件传给 iPhone，私钥保留在电脑上。在 iPhone「设置 → 通用 → VPN 与设备管理」安装证书，再到「通用 → 关于本机 → 证书信任设置」开启信任。用 Safari 打开 `https://192.168.1.23:8788`，选地图并点「单人试玩」。轮到你时点「摇手机投骰」并允许运动访问。测完可在「VPN 与设备管理」移除这个证书描述文件。

## 两种玩法

- **Island Market（海岛集市）**。放村庄和道路，投骰获得资源，通过交易和建造争取在自己的行动阶段拿到 10 分。4 人、5–6 人、7–8 人分别使用 19、30、37 格棋盘，各有八张地图。棋盘默认使用 2D，可以切换到 3D。
- **Number Cove（海岛猜数）**。每轮秘密选一个 0–10 的整数，最接近全桌平均数的人各得一分。三轮后最高分获胜，可以并列。

手机底栏常驻显示自己五种资源的数量。全桌报价出现在资源栏上方，公共屏同步显示报价人、给出的资源和想换的资源。比分栏显示各玩家的资源总数。点底栏可以回到棋盘、查看手牌或进入集市。右侧按钮随阶段切换，轮到你时可以直接掷骰子、选路口或前往回合操作。

在自己的主行动阶段打开「集市」，选好给出和索取的资源，点「向全桌报价」。你能看到谁已应约、谁暂不交换、谁还没回应。其他玩家可以直接在报价条上点「愿意交换」或「暂不交换」，也可以在成交前改主意。选定一名应约玩家并确认后，双方才会交换资源。修改报价后，其他玩家需要重新应约。

同一浏览器重新打开房间即可恢复原席。换机或清除网站数据前，在房间菜单保存一次性恢复码。

轮到你投骰时，可以轻点骰盘，或按住骰子来回滑动，听到碰撞声后松手投骰。用支持运动传感器的手机通过 HTTPS 打开游戏，还可以在骰盘下点「摇手机投骰」。如浏览器询问运动权限，允许后连续摇动手机，再停稳片刻，两颗骰子就会落定。「骰子音效」与背景音乐可以分别开关。

[贡献和测试](CONTRIBUTING.md) · [Cloudflare 部署](docs/hosting.md) · [素材清单与 Blender 提示词](docs/assets.zh-CN.md) · [MIT 许可证](LICENSE)
