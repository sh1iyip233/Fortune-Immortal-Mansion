# 造化仙府 客户端（无微信登录副本）

本目录是 `unpacked/` 的副本，已打补丁：**绕过微信 / Tuyoo SDK 登录，改为本地 uid 直登**，连接本地单机服务端 `ws://127.0.0.1:5300/ws`。原始 `unpacked/` 未被修改。

## 改了哪 4 处

文件：`_subpackages_main_game_/subpackages/main_game/game.js`

| # | 位置 | 原逻辑 | 补丁后 |
|---|------|--------|--------|
| A | `GameStart` 的 `login` 步骤 | `x.Instance().Login(...)` 调平台 SDK，成功后 `FinishSDKLogin` | 直接 `e.FinishSDKLogin(本地登录数据, i)`，不再调 SDK |
| B | `PreLoginMgr.OnSDKLogined(e)` | 要求 `e` 必有 SDK 字段 | 开头 `e=e||{本地登录数据}`，缺省也能走 |
| C | `OnSDKLogined` 里 `WsUrl` | `wss://ip:port/ws` | `ws://ip:port/ws`（本地服务端是明文 ws） |
| D | `LoginData.GetGameServerUrl()` | 仅 DEBUG 下才用本地保存的 `ServerWss` | 始终优先 `ServerWss`，缺省 `ws://127.0.0.1:5300/ws` |

“本地登录数据”形如：

```js
{
  userId: Number(wx.getStorageSync("~uid") || localStorage.getItem("~uid")) || 123456,
  userName: "local",
  authorCode: "authorCode",
  purl: "",
  token: "local_token",
  wxgame_openid: "",
  wxgame_session_key: "",
  tcpsrv: { ip: "127.0.0.1", wsport: 5300 }
}
```

`~uid` 就是登录界面里“Uid”输入框保存的键（`LocalStorageManager` 前缀为 `~`）。不填则用 123456。

## 怎么用

1. 启动单机服务端：
   ```bash
   cd server
   node index.js
   ```
   > 服务端监听地址/端口由 `server/config.json`（或本地覆盖 `server/config.local.json`、环境变量 `ZH_HOST`/`ZH_PORT`）控制，默认 `0.0.0.0:5300`。客户端补丁默认连接 `127.0.0.1:5300`；若改了端口，请在登录界面填写对应服务器地址。
2. 用本目录运行小游戏（仍需微信/开发者工具提供小游戏运行时；本补丁去掉的是**登录依赖**，不是微信运行时本身）。
3. 登录界面：
   - 直接登录：会以 `~uid` 或 123456 作为本地账号，连 `ws://127.0.0.1:5300/ws`；
   - 若界面可输入服务器：填 `127.0.0.1`（会拼成 `ws://127.0.0.1:5300/ws`），也可直接选内置“本地服”（`ws://localhost:5300/ws`）。
4. 开发者工具需勾选“不校验合法域名…”，否则 `ws://` 会被拦截。

## 重新生成副本

```bash
# 在项目根目录执行
rm -rf client_nologin
cp -r unpacked client_nologin
node tools/apply_no_wechat_login.js      # 4 处替换，带唯一性断言
node --check client_nologin/_subpackages_main_game_/subpackages/main_game/game.js
```

## 说明与边界

- 补丁只移除“登录必须走微信 SDK”这一环；引擎里 Cocos 自带的 `wx.login` 适配层与统计/支付/分享等未动（它们不属于登录必经链路）。
- 客户端仍是微信小游戏构建，必须在微信小游戏运行时（开发者工具/微信）里加载，不能直接双击 HTML 运行。
- 未改 `unpacked/`；如需回退，直接用原副本或重新解包 `wxapkg/`。
