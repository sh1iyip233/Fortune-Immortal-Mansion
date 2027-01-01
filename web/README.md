# 造化仙府 · 网页运行版（实验）

把微信小游戏《造化仙府》的 Cocos 构建放到浏览器里运行的最小运行时（`wx` shim）。

## 当前状态

已验证：

- 游戏在浏览器中**正常启动并渲染**。
- 游戏先通过 `auth.js` 完成账号登录/注册（HTTP 5300），再通过 `wx.connectSocket` 连上多账号本地服务端 `ws://127.0.0.1:5300/ws`（WS 首包携带 Token，存档按 `u_<uid>_s_<sid>` 隔离）。
- 完成 `CSServerListLS → SCServerListResp` 往返，并持续心跳 `CSPing → SCPong`。
- **登录链路已打通**：`CSLogin → SCLoginResp + SCLoginComplete`。
- **本地配置表已加载**：从本目录 `config/` 提供客户端 CDN 配置包（`config4.6.3.0.bin`，830 个 JSON，670 张表），登录后 `Tables` 非空。
- **主界面已渲染**：进入大厅后可见头像/货币栏、等级、场景地图、底部功能栏，并持续与本地服务端通信（建造初始化、KV 存储、延迟统计、战斗对象等请求均有响应）。
- **邮件面板**：NX 邮件频道返回真实邮件（系统/公告/战报），可打开、领取；`ContentArgs` 为合法 JSON，不再出现解析异常。
- **活动大厅**：登录推送 `SCNotifyAllActivityInfo` 后，“超值活动”等页签显示配置中的活动与奖励进度。
- **出城地图**：`CSEnterMapReq` 返回真实 `WorldInfo`，服务端按官方 SLG 配置生成资源/妖兽节点并通过 `SCNotifySceneMessages` 延迟推送；地图可加载雪原、显示并选中节点，搜索/移动有服务端响应。
- **界面文案本地化**：客户端语言包（`localization_Chinese`）现在从本地配置包真实加载，任务页签、按钮、活动文案等不再空白。
- **每日任务**：服务端改用官方每日任务（`task_system=11`，如 1201/1204/1216/1206/1219），每日任务页签可见、可领取并跨天重置。
- **坊市**：客户端会按 `serverList` 过滤商品，而本地单机服的 `OrgServerId` 不在官方区间（1001+）内，导致坊市列表为空。Web 运行时现在对单机模式忽略该过滤，坊市 9 个页签都能显示真实商品、限购与价格，购买/刷新已联调通过。
- **仙门改为原版界面**：安卓包（TapTap 1.0.9.4）内置 Gecko 壳，加载官方 Cocos **web 构建**：`https://172-zhxf-volcdn.bjxuejing.cn/172-zhxf/app/web_shell/Release/officialtaptap/web-mobile/`（settings 的 `assets.server` 为空，脚本在 `assets/<Bundle>/index.<hash>.js`）。从该构建取回 4.6.3.0 的 `GuildBundleScript`、`SLGArenaBundleScript` 放进 `web/subpackages/<Name>Script/game.js`，并从资源 CDN 镜像 `GuildBundle`/`SLGArenaBundle` 的 `config` + `import/` 文件。服务端登录时主动下发 `SCPlayerSelfGuildInfosResp`（客户端平时只在打开仙门后才请求，否则 `GuildData.mGuildId` 一直是 0），左侧「仙门」按钮按 `IsHaveGuild()` 走官方 `GuildMainInfoView`（组名 **Panel**）或创建/加入界面；主界面显示存档里的仙门名/掌门/成员/公告，并会自动弹出官方的「任命管理」「域外天魔」提示。web 构建的脚本用 Babel regenerator 编译，而小游戏引擎的 helper 只导出 `asyncToGenerator`；`harness.js` 在加载这两个脚本时把 `=t.regeneratorRuntime}` 内联替换为「调用全局 regenerator 的包装函数」，并由官方 web shell 的 `polyfills.bundle` 提供全局运行时。截图见 ui-guild-main-final3.png。
- **竞技场**：原版 `SLGArenaMainPop` 已能打开（含宁雪引导对话）；服务端 B1 已把 `PkBeginSeconds/ShowBeginSeconds` 从秒改为毫秒并补 `Info/SelfRank`，面板不再秒关。左侧假面板 Dock 已删除，官方入口为斗法台建筑 / 玩法-斗法活动；完整挑战闭环待服务端 B4。
- **塔防已恢复为原版界面**：`TowerBundle`/`TowerBundleScript` 随包提供，此前打不开是引擎适配层缺少 `wx.setPreferredFramesPerSecond`（`TowerBundleScript` 调用时抛 `is not a function`）。`harness.js` 的 `wx` 兼容层补上该空实现后，`PrepareTowerRushEntry()` + `ShowTowerRushStage()` 可正常进入原版塔防战斗（含新手划动引导、暂停按钮）。左侧「塔防」按钮现在直接走这条原版入口，不再弹出替代面板。截图见 ui-tower-via-dock2。
- **官方 CDN 资源结论**：资源站 `https://172-zhxf-volcdn.bjxuejing.cn/172-zhxf/Release/Resources/` 提供资源分包（`remote/<Bundle>/config.<版本>.json` + `import/<uuid前两位>/<uuid>.<hash>.json`），但**不提供**脚本分包；脚本只在代码包/web 构建里。微信小游戏代码包（本机转储与微信 4.x 缓存 `radium/users/<id>/applet/packages/wxc5c6c4e6b4b0075f/{176,180}`）都只有已打开过的 20 个分包，`GuildBundleScript`/`SLGArenaBundleScript` 因从未在小游戏里触发而缺失——这就是改从安卓包内置 web 构建取脚本的原因。
- **大厅入口联调**：已截图验证 首充（跳过缺失视频后显示仙品孙悟空奖励）、玩法活动（冲关福利）、仙友（聚仙阁建成后显示仙友列表）、仙门（原版创建/加入界面）；玩法气泡显示客卿/登天塔(开服第3天)/凿灵脉。竞技场原版面板可打开但内容待 SLG 赛区协议，入口暂用本地数据面板；塔防已可原版进入。
- **成长任务 / 宗门悬赏**：成长任务页签现在显示官方主线/支线任务并可领取；宗门悬赏个人页签显示 3 个官方悬赏任务与奖励（由服务端返回真实 `DelegationInfoStruct`）。
- **七日签到（七日登录）**：服务端按官方 `seven_reward_tbsevenreward` 组 108 下发活动状态（`SevenDaySignInfo.RewardedDayNums`）并处理 `CSActivitySevenDaySignTakeReward`（按角色创建日解锁、真实发奖、持久化）。由于原「超值活动」第二个页签依赖缺失的 BattlePass 分包、内容一直空白，web 端把该页签路由到官方 `SevenRewardPop`，现在能看到 7 天奖励、可领标记并真实领取。
- **聊天传输**：服务端已提供本机 IM 聊天通道（客户端通过 WebSocket `/chat` 与会话鉴权接入，支持频道/私聊消息收发与历史记录）；服务端未下发 `ChatBaseUrl` 时，客户端不再反复尝试连接并刷屏控制台。
- **缺失分包已补全**：49 个 `*Script` 脚本分包全部就位（其中 34 个来自官方 4.6.3.0 web 构建 `officialtaptap/web-mobile/assets/<Name>/index.<ver>.js`）；28 个远程资源包从 `app-config.subPackages` 移除，改由官方 `volcdn` 按 `remote/<Bundle>` 加载。
- **引导遮罩兜底**：客户端在某些引导步骤缺少展示资源时会留下全屏输入遮罩；`harness.js` 的看门狗在 3 秒无可见引导步骤后自动释放，主城保持可点击。

当前范围与已知限制：

- 世界地图：节点浏览、选中、搜索、移动，以及行军/采集/战斗结算均已由服务端权威实现并落盘（Web 端可直接操作）。
- 仙门与跨服玩法：Batch A/B 已补齐仙门灵池、庆典宝箱、仙门活动（周 Boss/讨价还价/仙门宝库/付费仙舟）、仙门管理，以及跨服 GVG、邀请赛/王座、赛季、转服等协议的服务端校验、真实奖励与状态推送；原版面板在缺少对应配置或未解锁时仍可能展示空结构。
- `PetBundle`/`TowerHostBundle` 在官方 web 构建中也不存在，属于可选资产预加载；harness 对其返回成功并打印一次性说明，不再出现 404。`PetBundleScript` 正常。

## C1/C2 修复记录（2026-12-13）

- **脚本分包补全**：从官方 4.6.3.0 web shell 下载 34 个缺失 `*Script` 到 `web/subpackages/<Name>/game.js`，并生成与客户端 `bundleVers` 匹配的 `config.<ver>.json`。`wx.loadSubpackage` 现在对**所有** `*Script` 统一走 `fetch` + `regeneratorRuntime` 兜底 + 去重，不再只特判 Guild/SLG。
- **远程资源包**：`app-config.subPackages` 移除 28 个本地不存在的远程资源包 + `GuildBundle`/`SLGArenaBundle`，由引擎从 `https://172-zhxf-volcdn.bjxuejing.cn/172-zhxf/Release/Resources/remote/<Bundle>/` 加载；本地已有且可用的 7 个资源包保留。
- **CDN 固定**：`172-zhxf-hwcdn` 统一改写为 `volcdn`，消除浏览器 PNA/`ERR_FAILED`。
- **控制台清理**：按 host 屏蔽离线埋点（`cbi.tuyoo.com`/`datanexus`/`umeng`/`bugly`）；补 favicon；`serve.js` 对 `/usr/...` 返回 204；清理旧 `cocos/cache*` 键；`PetBundle`/`TowerHostBundle` 按可选资产处理。
- **假面板移除**：删除 `LP_FALLBACK`、旧假面板脚本调用（历史记录中的 `GET :5301/panels` 假面板端点；当前真实管理后台在服务端主端口 `/admin`，见下文 Batch C）以及假仙门/竞技场/塔防渲染与失败回退；默认不再注入任何本地 Dock。仅 `?debug=1` 显示右下角单个 ⚙ 按钮（画质 + 官方入口），不遮挡游戏 UI。
- **官方入口预加载**：大厅就绪后自动预加载 `GuildBundleScript`/`SLGArenaBundleScript`，修复“底部仙门按钮点了没反应 / 直调 Guild 导致 Group-Panel 清空”的模块实例化时序问题。
- **`wx.request` 语义修正**：默认按微信行为解析 JSON（`dataType:"json"`），引擎 XHR 显式传 `dataType:"other"` 时保留纯文本，修复 ChatCocos `JSON.parse("[object Object]")`。
- **调试参数**：`?debug=1` 打开调试面板；`?nosocket=1` 用于离线加载冒烟（不连接 5300，避免多客户端互踢）。

## 运行

1. 启动单机服务端（端口 5300）：
   ```bash
   cd ../server
   node index.js
   ```
2. 启动静态服务器（默认端口 8088，推荐用内置 Node 压缩与 Range 静态服务，比 `python -m http.server` 节省 ~77% 启动流量且支持手机局域网访问；可用 `ZH_WEB_PORT=8090` 或 `--port 8090` 修改端口）：
   ```bash
   cd web
   npm start            # 等价于 node serve.js（零依赖，无需 npm install）
   ```
   （也兼容 `python -m http.server 8088 --bind 127.0.0.1 --directory web`，但 Python 简易服务器不提供 `/runtime-config.json` 与 Range 优化）
3. 浏览器打开：[http://127.0.0.1:8088/](http://127.0.0.1:8088/)（手机同一 Wi-Fi 下直接打开 `serve.js` 打印的局域网地址即可，WebSocket 会自动连向局域网主机）

> 服务端默认读取 `server/config.json`（端口/主机/协议/数据/日志目录），可在 `server/config.local.json` 或环境变量（`ZH_PORT`、`ZH_HOST`、`ZH_DATA_DIR` 等）中覆盖，详见 [../server/README.md](../server/README.md)。管理后台由服务端主端口直接提供：`http://127.0.0.1:5300/admin`（API 位于 `/api/admin/*`）；旧 `5301/panels` 仅为历史兼容的只读面板数据端点，不是管理后台。
>
> 网页端后端地址支持动态配置：`serve.js` 读取 `ZH_SERVER_PORT`（默认 5300）、`ZH_API_BASE`、`ZH_ADMIN_URL` 并通过 `GET /runtime-config.json` 下发 `{ apiBase, adminUrl, wsPort }`；`auth.js` 按 **URL `?api=...` → `localStorage['zh_api_base']` → `/runtime-config.json` → `http://<当前主机名>:5300`** 的优先级解析后端地址。登录面板和游戏内右上角账号胶囊都提供「服务器设置」（可保存/重置后端地址）与「管理后台」快捷入口。也可在页面地址加 `?api=http://127.0.0.1:5300` 临时指定。

可选 URL 参数（性能/调试）：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `quality` | `auto` | `low`（流畅省内存：30帧/DPR 1/关MSAA/纹理降采样）、`mid`（均衡：45帧/DPR 1.25）、`high`（高画质：60帧/DPR 2）；`auto` 会按手机硬件自动分档，也可点左侧「画质」按钮切换 |
| `viewport` | `portrait` | `full` = 按整个窗口绘制（旧行为） |
| `dpr` | 按画质档位 | `raw` = 不限制；也可手动写 `1`、`1.5` 等 |
| `fps` | 按画质档位 | `0` = 跟随 `cc.game.frameRate`（60）；`30`/`45`/`120` 可手动覆盖 |
| `aa` | 按画质档位 | `0` = 关闭 WebGL 抗锯齿（移动端大幅省填满率与显存），`1` = 开启 |
| `texScale` | 按画质档位 | 手动指定大图纹理缩放（如 `0.5`、`0.75`、`1`） |
| `rgb565` | `1` | `0` = 关闭不透明地图/JPG 的 RGB565 半精度显存优化 |
| `debug` | `0` | `1` = 开启全量 `console` 捕获与标题栏日志镜像（默认关闭以省 CPU） |
| `nosocket` | `0` | `1` = 离线冒烟：不连接 5300，避免多客户端互踢（不登录，仅验资源/脚本加载） |

示例：`http://127.0.0.1:8088/?quality=low` 或 `http://127.0.0.1:8088/?dpr=1&fps=30`

> 配置包 `web/config/Release/4.6.3.0/config4.6.3.0.bin` 取自游戏官方 CDN 的同版本配置，已随本目录保留；引擎的 `CONFIG_URL` 已改为按当前页面 `location.origin` 读取 `/config/...`，换端口/主机也能用。

## 组成

- `index.html`：页面入口，加载 `harness.js`，预加载完成后注入 `game.js`。
- `harness.js`：微信小游戏运行时垫片
  - `define`/`require` 模块加载器（支持子包根路径解析、多斜杠归一化）
  - `wx` API（canvas/image/audio、storage、`loadSubpackage`、`getFileSystemManager`、`connectSocket`、`loadFont`、触摸/鼠标事件等）
  - `setImmediate`（基于 `MessageChannel`；不依赖已被适配器改写的 `window.addEventListener`，也没有嵌套 `setTimeout(0)` 的 4ms 限制）
  - 竖屏视口：只给引擎一个 720:1280 的绘制缓冲，CSS 居中显示，避免每帧清屏/合成大量黑边
  - 动画帧：原生 `requestAnimationFrame` + 按 `cc.game.frameRate`（默认 60）节流
  - `WXWebAssembly → WebAssembly` 适配（含 `.br` 预解压后的 `.wasm`）
  - 预加载 `manifest.json` 中全部 JSON 到内存，供引擎同步 `readFileSync`
- `game.js`、`assets/`、`subpackages/`：由 `client_nologin/`（已去微信登录）合并而来
- `config/Release/4.6.3.0/config4.6.3.0.bin`：官方 CDN 同版本配置包，供客户端原有 CDN 分支加载
- `manifest.json`：所有 JSON 文件清单（`readFileSync` 的同步源）

## Web 运行时性能优化

`harness.js` 针对浏览器环境做了以下几项优化，默认开启：

1. **竖屏绘制缓冲**：引擎的 `screenWidth/windowWidth` 只上报 720:1280 的视口，canvas backing store 与 CSS 尺寸都按这个比例生成。原实现给的是整个窗口（如 2040×1020），Cocos 再把竖屏场景居中画在中间，GPU 每帧要清屏/合成 3 倍以上的无效像素。现在绘制面积与实际画面一致，视觉不变（黑边仍在页面背景上，但不再进 WebGL）。
   - `?viewport=full` 可恢复整窗绘制（调试用）。
2. **DPR 上限 2**：高 DPI 屏幕上避免 3x 甚至更高的 backing store；`?dpr=raw` 使用原始 DPR，`?dpr=1`、`?dpr=1.5` 可手动指定。
3. **原生 rAF + 帧率节流**：旧实现用 `setTimeout(16)` 驱动，实际约 59Hz，和 60Hz/165Hz 的合成器不同步。现在用原生 `requestAnimationFrame`，并按 `cc.game.frameRate` 节流（Cocos 3.8 的 ticker 本身不跳帧，165Hz 屏会直接跑 165fps）。`?fps=N` 可覆盖，`?fps=0` 表示只跟随 `cc.game.frameRate`。
4. **持久化修复**：引擎会把 `window.localStorage` 换成 `{setItem: wx.setStorageSync}`；旧版 `persist()` 又用这个 shim 写回 `__wx_storage__`，触发无限嵌套，实测存档膨胀到 **402MB**，每次 `setStorageSync` 都要序列化整棵字符串，启动时还要解析它。现在改用引擎加载前捕获的真实 Storage，容器 key 为 `__wx_storage_v2__`，写入 50ms 防抖、4MB 上限，并自动清理旧 key。启动与存档 CPU 明显下降。
5. **输入坐标**：canvas 居中后，触摸/鼠标坐标需要减去画布原点。引擎适配器会改写 `canvas.getBoundingClientRect`，并可能在 target 阶段改写事件坐标；现在在 window 捕获阶段用原生 `getBoundingClientRect` 做换算，点击/拖拽与画面位置一致。
6. **`MessageChannel` 版 `setImmediate`**：资源/配置流水线里有大量微任务，替代 4ms 节流的 `setTimeout(0)` 可加快加载。
7. **配置表按需解压（Lazy ZIP Store）**：原版 `ConfigManager2` 会把 4.84MB 的 `config4.6.3.0.bin` 一次性全部解压为 830 份 UTF-16 JSON 字符串常驻 `mConfigRaw`（实测占 **151 MB** JS 堆）。现在直接解析 ZIP 中央目录，仅常驻 4.84MB 压缩字节，查表时按需 `pako.inflateRaw` 解压单张表，同时跳过无用的百万级数组 MD5 计算，JS 堆大幅下降且冷启动更快。
8. **WebGL 智能纹理显存压缩与降采样**：大厅背景 `LobbyMap` 176 张瓦片默认以 32-bit `RGBA8` 全量常驻（占 **165 MB** 显存）。现在在 WebGL 上传边界自动把不透明地图瓦片/JPG 转为 16-bit `RGB565`（立省 50% 显存），在低/中档移动设备上对大图按 `0.5x`/`0.75x` 降采样并保持归一化 UV 100% 精准，同时禁用 `LobbyMapBgLoader.PreDownloadNext` 预下载下一张地图；低档下 GPU 纹理显存由 **285 MB 降至 ~79 MB（-72%）**。
9. **消除 `downloadFile` Blob 泄漏与假 `cacheManager`**：旧版 `wx.downloadFile` 为每个远端资源创建 `URL.createObjectURL(Blob)` 且永不释放，同时引擎微信 `cacheManager` 每 500ms/2000ms 序列化千条缓存列表写入空实现。现在图片/远端资源直接走浏览器原生 HTTP 磁盘缓存（`crossOrigin="anonymous"` + `decoding="async"`），彻底关闭假 `cacheManager`。
10. **低端手机自适应分档与省电策略**：自动识别移动设备与硬件核心/内存（默认 `low`/`mid`/`high` 三档，支持左侧「画质」按钮随时切换），中低档关闭 WebGL MSAA、限制 DPR 与目标帧率（启动加载期保持 60Hz 避免拖慢加载，进入大厅后启用帧率控制与无操作 8 秒自动降帧），接入 `visibilitychange` 后台切出自动暂停引擎与音频、完善 `<audio>` 销毁释放、`textCache` 启动后自动驱逐大 JSON、稳定 `BUILD_TAG` 支持 HTTP 与 V8 字节码缓存，并精简默认 `console` 包装。
11. **压缩静态服务 (`serve.js`)**：内置零依赖 Node 静态服务，自动 Brotli/Gzip 压缩与 ETag 缓存，27MB 核心 JS/JSON 传输压缩至 ~6.2MB（-77%）。


## 已对引擎/客户端做的必要补丁

- `subpackages/engine/game.js`
  - 适配器不再把 `location` 拷贝到 `window`（否则浏览器会跳转到 `[object ArrayBuffer]`）
  - `oF` 支持直接实例化 ArrayBuffer 形式的 wasm
  - `CONFIG_URL` 改为 `location.origin + "/config/…"`，从本地静态目录读取配置包
- `subpackages/main_game/game.js`
  - 跳过阻塞埋点 `GALog.track`、`wxOnshowAction`
  - 登录前恢复 `AwaitConfigLoaded` 轮询，确保配置表加载完成再发 `CSLogin`
  - `CreateTables` 默认选择基础配置服务器（serverId 0），避免“Config server must be selected”
  - 配置/语言加载的若干容错（语言加载跳过、`GetLoginFshjServerList` 缺表时返回空列表）
  - 预置共享 `window.pb` 对象，供引擎 `cola` 的 `specificScope` 捕获
- `client_nologin` 原有补丁：绕过微信 SDK 登录、默认连 `ws://127.0.0.1:5300/ws`

## 已知限制

- 本项目是“把微信小游戏搬到浏览器”的实验性垫片，不是官方 Web 构建；控制台保留了若干 `@@` 开头的调试标记，便于排查。
- 音频自动播放会被浏览器拦截（已忽略异常），不影响画面。
- 竖屏游戏在桌面浏览器中会按比例居中显示，两侧留黑边。

## R2 修复批次（BUILD_TAG = 4.6.3.0-opt8）

本轮针对 R1 真机打回项与 C3 的补丁（均在 `web/` 内，未改 `server/`）：

1. **仙门真入口 + 引导死锁**
   - 追清实际回调链：`LobbyBottom.On_Btn_BtnGuild` → `GuildData.OpenGuildWindow()`。
   - 进入大厅后立即包装 `OpenGuildWindow`：先加载 `MainBundleScript` → `GuildBundleScript`，并显式 `loadBundle("GuildBundle")`，再调用原函数；若 `IsUnlockSystem(Guild)` 吞掉调用，则直接打开官方 `GuildIntroPop` / `GuildMainInfoView`。
   - 引导看门狗改为“时间制”：可见步骤阻塞 6 秒、不可见阻塞 3 秒即释放输入并隐藏卡住的 `Group-Guide/Guide`；打开仙门时若引导仍盖在窗口上也会自动让位。
   - 实测（强制显示引导组 1081）：点 `BtnGuild@` 后官方仙门主界面正常出现（`login6/guide-guild-opt8.png`）。

2. **`BtnTaoFa@` 不是死按钮**
   - 原回调是 `IsUnlockSystem(PVE=330)`；当前账号未修“荡魔仙葫”，官方解锁提示为“修筑【荡魔仙葫】后开启”。
   - 现在点击会显示该官方条件（并保留“功能未解锁”兜底），不再无反馈。

3. **竞技场官方入口**
   - `SLGArenaData` 启动时主动发 `CSGVGDouFaListReq`，并给 `CanShowEntrance()` 增加“按客户端配置/解锁状态”兜底，解决“必须先打开面板才请求列表、但入口又要求列表”的鸡生蛋问题。
   - 显式预加载 `SLGArenaBundle` 资源包（`UIManager.ShowWindow` 不会自动加载它）。
   - 实测拖动大厅地图把 `building_16001`（斗法台）拖到屏幕内，点建筑底座即可打开官方 `SLGArenaMainPop`；显示“三界斗法 / 试炼斗法”、倒计时、参赛要求“不限”、当前排名、奖励预览（`login6/arena-building2.png`）。

4. **境界越界**
   - 服务端已把主殿等级封顶 33；客户端再按 `TbBuildingV2Jingjie` 最大 id 夹紧，并静默越界分支。
   - opt8 冷启动无 `[RoleRelamTitle] / [RoleRealmTitleEx] 无法找到境界配置` 报错。

5. **战令 10102**
   - 删除 `MainBundleScript.SelectedTab` 中把 `10102` 强制重定向到 `SevenRewardPop` 的 hack；真实 `BattlePassPanel` 可打开并显示积分/奖励轨道（`login5/bp3.png`）。

6. **邮件默认页**
   - `MailPop.GetDefaultOpenChannel()` 在无未读时优先“系统”频道，避免第一眼看到空的“战报”；服务端 B5 也已补齐 3 个频道。

7. **Leviathan 视频噪声**
   - 浏览器端没有 `wx.createWorker`，原 `WX_API_LEVEL=2` 必然超时。
   - `loadSubpackage("leviathan_wasm")` 先加载单线程 `leviathan_wasm/game.js`，并把 `WX_API_LEVEL` 固定为 1；`window.leviathan` 正常存在，启动无 `WASM初始化超时 / destroy response timeout`。

8. **静态服务压缩**
   - `serve.js` 对 >2MB 的 JS（`main_game` 8.9MB、`MainBundleScript` 10.9MB）改用 Brotli quality 1 / gzip level 1，冷启动从 ~26s 降到 <1s，避免浏览器 `Failed to fetch`。

> 横向页签（坊市 `TabList@`：view 654 / content 1302；超值活动：view 667 / content 8482）是 `cc.ScrollView horizontal=true`，并非硬裁切；可用横向滑动/拖拽看到后面的页签。R2 验收时请按滑动方式复核。

### R2b 补充（opt10）

- **首击被吞**：`Group-Guide/Guide/Finger@` 的 `cc.BlockInputEvents` 现在每 0.7s 强制关闭（只保留手指视觉，不再拦截输入）；`GuideBlockInputLayer`/`LobbyBlockInput`/`BlockEvent@` 同步释放。
- **隐藏的全屏拦截**：断线重连后 `Group-System/OkCancelPop`（“游戏连接已断开/重新连接”）有时仍 active 并带全屏 `BlockInputEvents`，而 socket 已恢复。harness 在 socket open 时自动关闭该过期弹窗（`@@ stale disconnect modal dismissed`），避免“点哪都没反应”。
- **仙门首击同步化**：`GuildData.OpenGuildWindow` 包装器预加载并缓存 `CommonUIInterface/IUIManager/PREFABS`，点击时同步调用原函数并在 220ms 内兜底打开官方仙门；不再等 ~1s 异步链。
- **仙门底栏「成员」** 正常：命中节点 `BottomLayout@/BtnLayout/BtnAllInfo@`（world 207,72 → 720×1280 CSS 207,1208）。之前点在按钮下方所以无响应。
- **GuildTechMain 关闭**：`CloseBtn@`（world 677,1166 → CSS 677,114）绑定 `On_Btn_CloseBtn`；另加 `On_Btn_BtnClose/BtnCloseBtn/BtnBgClose` 别名兼容旧 prefab 绑定。关闭后若弹出官方“任命管理”提示（稍后再说），不是关闭失败。
- **坊市 `[LeviathanWebVideo] setFile失败` / `Failed to set video file`** 改为一次性 info 日志并跳过视频，不再 `console.error`。
- **竞技场结算**：`ShowGVGDouFaBattleResult` 对 `cacheDefendData`/`SelfRank` 缺失做防御性回退（用 `RespV2.DefendRank/SelfRank`），避免空战斗场景卡死；结算后 20s 内不再误报“网络不佳，请稍后再试~”。
- **实测命中坐标（720×1280）**：坊市页签 `Content/TabList@` world y=873 → 横向拖拽 y=407；商品购买按钮 `FangShiItem/BtnBuy@` world y=596 → y=684（首列 x=145）；购买确认 `FangShiBuyPop/Node/BuyButton@` → (363,828)；主城建筑点底座多边形后约 1.5–2s 聚焦动画结束才弹面板（如 building_1001 可用 world 400,700 → CSS 400,580）。

### opt11（首击彻底根治 + 动态坐标助手）

- **首击**：除 0.7s 轮询外，直接给 `cc.BlockInputEvents.prototype.onEnable` 打补丁——凡 `Finger@` / `GuideBlockInputLayer` / `BlockEvent@` / `LobbyBlockInput` 上的阻塞组件一启用就自动 `enabled=false`（视觉保留、永不拦截）；同时在 `touchstart`/`mousedown` 捕获阶段再释放一次。
- **玩法气泡**：`LobbyModelSelect` 官方内容只有 Encounter/登天塔/矿脉 + SLGArena（塔防不属于玩法气泡），实测有 4 项非空；塔防走官方任务/接口 `CommonUIInterface.PrepareTowerRushEntry → ShowTowerRushStage`（实测打开 `TowerMain`）。
- **动态坐标助手（测试用，无副作用）**：
  - `__zhFind("BtnAllInfo@")` → 返回当前激活节点路径
  - `__zhPoint(path)` → 返回 CSS `{x,y}`（按 canvas/scale 动态计算，不再写死相机坐标）
  - `__zhClick(path)` / `__zhClickName("BtnAllInfo@")` → 触发该官方 Button 的 clickEvents 原 handler
  - `__zhScroll(path, 1)` → 驱动官方 `cc.ScrollView`
  - `__zhTower(2001)` → 官方塔防入口
- **实测**：坊市 `TabList@` 真机触摸拖拽 `scrollOffset.x 0 → -572`（max 648），第 5~9 页签可见；仙门 `BtnAllInfo@` 打开成员列表（`On_Btn_BtnAllInfo`）；`BtnShenji@` 打开 `GuildTechMain`，`CloseBtn@` 正常关闭（`On_Btn_CloseBtn`）。这些按钮的 world 坐标会随布局变化（成员从 207→263），必须用动态查询。

### opt12（R3 打回：主殿点击 + 奖励弹窗首帧）

- **P1 主殿 `building_1001` 真机点不开**，实测由两层原因叠加：
  1. **引导根层残留拦截**：`Canvas/Groups/Group-Guide` 根节点自身注册了 touch-start/move/end/cancel，且 `Guide/Finger@` 是 720×1280 全屏触摸节点；引导步骤结束后根节点仍 active（所有步骤子节点均无可见内容），导致所有真实点击被吞，`Map@` 收不到 `CheckClickBuild`。
     - 修复：`guideIdleGuard()` 每 tick 检测“引导根 active 但没有任何可见步骤”（Conversation@/Bubble@/Finger@/Frame@/Transition@ 及 Sprite/Label/Skeleton 内容 + UIOpacity）；连续 2 tick 无可见步骤 → `Group-Guide.active=false`；一旦出现真实步骤内容（连续 2 tick）再自动置回 active。
     - 实测：kill 前真实点击 (334,594) 时 `LobbyMapBuildingCtl.CheckClickBuild` 一次都不触发；guard 生效后同一点击 `CheckClickBuild` 正常触发，面板打开。
  2. **首开惰性加载**：`LobbyPanel.OnBuildInfoShow` 首次才 `LoadPrefabAsync(LobbyBuildInfo)`，且内容 prefab `CommonContent` 在 `OnShowContent` 里再异步加载；期间 `mIsLoadingBuildInfo=true` 会让后续所有点击直接 return。冷缓存首开 ~2-3s，面板才滑出。
     - 修复：`prepareBuildInfo()` 在大厅出现后**预挂载** `Prefab/Lobby/LobbyUI/LobbyBuildInfo`（idle、隐藏、无动画），并用官方 `LoadPrefabAsync(CommonContent, null, {BuildCfg:1001,…})` 预热内容 prefab；`OnBuildInfoShow` 增加“最新事件队列”，加载期间发生的点击不会丢。
     - 实测：真实鼠标点击 `building_1001` CSS (334,594) → +0.4s `mBuildCfg.id=1001`，+1.2s 面板完整可见（`.../scratch/b1001/v2_1200.png`）；0 console.error。
- **P2 CommonRewardPop 首帧白格**：根因是奖励图标 `SetItemSprite → LoadAssetAsync(spriteFrame)` 的纹理位图尚未上传，Sprite 先画成纯白方块（配置/frame 已存在），与列表数据无关。
  - 缓解：`CommonRewardPop.OnOpen` 先用“隐藏但参与渲染（UIOpacity=0）”的临时 Sprite 并行预热全部奖励图标纹理（实测 15/15 在 ~0.25s 完成），再延迟 0.75s 打开内容，使列表建格时纹理已缓存；仍可能有单格在分帧揭示动画的首帧短暂发白，约 1s 内自愈（不是持久空白）。
- 测试助手仍为 opt11 的 `__zhPoint/__zhClick/__zhFind/__zhScroll/__zhTower`；所有验收仍以真实鼠标/触摸事件为准。

### opt13（R3b 打回：主殿「升级」空指针 + 宗主属性 0 + 300 活跃度图标）

- **修复 `UpdateBuilding → OnInitView → ShowShentongPanel` 的 `forEach` 空指针**：
  - 根因：`PlayerData.GetSpiritClubAppearanceInfo(id)` 在时装/城堡外观配置缺失（`GetAppearanceCfgData` 返回 null）时返回 `null`，而 `UpdateBuilding` 直接 `.forEach`。
  - 修复（`subpackages/main_game/game.js`）：`GetSpiritClubAppearanceInfo` 无配置时返回空 `Map`；`GetSpiritClubRoleAppearanceInfo` 同理。
  - 顺带修复 `GetFairyConfAttrValueByType` 中 `GetRoleLevelAttr(lv)`/`GetRoleStarAttr(lv)` 为 undefined 时 `.get` 抛错（改为空 Map 兜底）。
  - 实测：真实鼠标点击主殿面板「升级」CSS **(569,486)**（`Top/BtnBuilding@`）→ 进入「30阶·返虚巅峰 / 境界已达巅峰」视图，`console.error` 0 条（hook 计数 0）。
- **宗主属性 攻击/防御/生命 = 0**：
  - 客户端链路：`BuildInfoShentong.UpdateAtributes → FairyData.GetFairyAttrValueByType(81000, 21000/22000/23000) → GetFairyInfoById(81000).Attrs.Props`；此前 `SCFairyQuery` 的 81000 无 `Attrs`，且 `SCPropInfo` 键为 1/3/4，面板读不到。
  - 客户端兜底（opt13b）：`GetFairyAttrValueByType` 在 `Attrs` 为空时回退 `PlayerData.GetPropById(t)`（EAttr：hp_f=21000/atk_f=22000/def_f=23000）。
  - 服务端同步修（server-dev）：`SCPropInfo` 同时下发 21000/22000/23000，`SCFairyQuery` 每只仙子补 `Attrs.Props`。
  - 实测（opt13b，reload 后）：面板显示 **生命 24.99万（249960）、攻击 9374、防御 4583**。
- **每日任务 300 活跃度“白圈”**：查证为 `icon_baoxiang3`——300 档特殊宝箱+光圈，spriteFrame/texture 均存在（texture 1606px，`texture.image` 可用），不是缺图/未加载；60–240 档为 `icon_baoxiang1` 蓝宝箱，属不同档位美术。
- **opt13b build tag**：`4.6.3.0-opt13b`（同时 bust `subpackages/*/game.js?v=` 的 1h HTTP 缓存，确保 main_game 补丁生效）。

### opt14（多账号与完整新号流程）

- **账号门禁（auth.js）**：打开 `http://127.0.0.1:8088/` 先显示登录/注册界面（调用后端 5300 的 `/api/auth/register|login|me|logout`），登录成功后按账号切换本地存储桶再启动游戏；右上角/左侧有当前账号胶囊，可切换账号或静音。
- **多账号存档隔离**：服务端为每个账号+服生成独立存档 `server/data/saves/u_<uid>_s_<sid>.json`（默认 clean 新号状态，初始奖励物品自动转化为弟子）。
- **新号主流程**：注册→开场引导→主城建造→第 101 章全部任务与章节奖励→102 灵根试炼招募/拒绝→103/104（练功房/灵池/伐木场/灵根碑/聚仙阁/仙友抽卡升级/讨伐 1-1 战斗）→105 章均已验证可推进。
- **建筑定时升级**：普通升级按 `buildingv2_tbbuildingv2levelup.time` 计时（挑战 3s、主城高等级 60s~30min），倒计时结束客户端发送 `CSSpiritBuildingExpand` 完成升级（`SCSpiritBuildingExpand/SCBuildingLevelUpV2`）；「立即完成」按 `quick_cost/quick_time` 扣灵玉、加速道具按 `speedup_map_id_time` 扣道具并缩短计时。
- **build tag**：`4.6.3.0-opt14`。
- 验收提示：若弹出官方「登天塔」弹窗（`Canvas/Groups/Group-Pop/ClimbingFacePop`，全屏遮罩），请先点右上 X 关闭再点击地图；这是活动弹窗而非卡死。

### opt15（获得物品弹窗先暗色几秒才恢复）

- **现象**：每次弹出「恭喜获得！」（`CommonRewardPop`），物品格先显示为暗色、数量隐藏（图1），过约 2.5 秒才恢复亮色图标和数字（图2）。
- **根因**：`patchRewardItemIcons`（opt12 为防首帧白格加的占位补丁）用 `ImageAsset.width > 0` 判断位图就绪；Cocos 3.8 的 `ImageAsset.width` getter 直接读 `_nativeData.width`，而预热节点销毁后 `AssetRelease` 会把 `ImageAsset` 引用计数降到 0 并清空 `_nativeData`（`texture._gfxTexture` 仍在、图标其实已上传可渲染）。于是该 getter 每次检查都抛 `TypeError: Cannot read properties of null (reading 'width')`（被内层 catch 吞掉），`ready` 永远为 false，只能等 `tries > 25`（2.5s）超时强制恢复；期间每个 item 的轮询还在控制台刷未捕获异常。
- **修复（`harness.js`）**：
  - 给 `cc.Texture2D.prototype.uploadData` 打标（上传过位图即 `__zhBitmapUploaded = true`），`isRewardIconReady()` 以该标记为准，`_nativeData` 仅作冷加载回退；不再访问 `ImageAsset.width`。
  - `SetRuntimeItemData` 时若图标已就绪直接正常显示（不再先染暗色），未就绪才进入占位，且就绪后下一轮 100ms 检查即恢复；兜底超时由 2.5s 缩短为 1.5s。
- **验证**：真实点击触发 `CommonRewardPop`（3 物品）逐帧采样，首帧即 `color=255`、数量 `active=true`，无暗色/白格；关闭等待 9s 资源释放后再开同样首帧正常；控制台无 `reading 'width'` 异常。
- **build tag**：`4.6.3.0-opt15`。

### opt17（护宗法宝甲教程卡「未点击完成」与任务奖励兜底）

- **现象**：教程建造 74001 护宗法宝甲后，有概率一直停在「封顶大吉 / 点击完成建筑」（`COMPLETE`）状态；塔防 20002 中法宝甲可正常攻击（客户端数据已是 Lv1/end0），但第二关结束后建筑仍显示未完成，且任务栏领取奖励无响应，刷新页面后恢复。
- **根因**：
  1. `BuildingCommon` 只在 `INIT_BUILDING` / `GROWN` / `LEVEL_UP` / `BUILD_INFO.REFRESH` 等事件调用 `UpdateBuilding()`；`SCBuildingInfoV2`/`SCBuildingInfoUpdate` 的 `DATA_UPDATE` 只刷新红点（`OnUpdateLvRedDot`）。并发 `CSBuildingRefreshV2` + `CSSpiritBuildingExpand` 响应帧交错时，视图按旧快照停在 `COMPLETE`，随后新快照写入数据（`NORMAL`）却不重建视图；塔防切场景只把 `LobbyMapNewView` 节点 `active` 关/开，`onEnable` 也不校正，于是页面刷新前一直停在「封顶大吉」。
  2. `BuildingDiffusionCmp.mIsSending` 只在 `DATA_UPDATE`（且 `!CheckBuildNeedLvlUp`）或 `REFRESH` 重置；服务端提前点按走 no-op（回旧快照 + 成功形状 `SCSpiritBuildingExpand`）时，客户端时钟超前会保持 `mIsSending=true`，后续点击被吞。
  3. `BuildingCDMgr.OnBuildLvUp → ProcessCD` 在升级已结束（`UpgradeEndTime === 0`，例如 `CSSpiritBuildingExpand` 成功响应附带的 `SCBuildingLevelUpV2`）仍立即发一次多余的 `CSBuildingRefreshV2(id, LEVELUP)`，正是与 Expand 并发交错的来源之一。
  4. 引导 50051 步骤 `5005113`（FINGER 74001）→ `5005114` 等待界面 `pop_GuideSelectFangYuTa`；若玩家点的是 `COMPLETE` 态法宝甲，`OnClickBuilding` 只发 `CSSpiritBuildingExpand` 提前 return，不会打开 `GuideSelectFangYuTa`（`OpenBuilding` case 129 要求 `Lv<1`），引导永久停在 `mIsGuide=true`：`TowerBattleWin.returnToLobby` 因 `Guide.IsGuiding()` 为真跳过 1085，`DoShowGuide` 也拒绝后续 50052；同时引导根层/手指监听残留会吞掉任务栏点击。`harness.js` 的 `guideIdleGuard` 定义后未被调用，`dismissStuckGuide` 也未必触发。
- **修复（均在 `web/harness.js`，未改分包 `game.js`）**：
  1. `patchBuildingSync()`（进入大厅后执行一次）：
     - `BuildingCommon.UpdateBuilding` 记录最近一次已渲染的 `状态|等级|UpgradeEndTime|可见` 键；新增全局 `BUILD_INFO.DATA_UPDATE` 监听，仅当状态/等级/结束时间/可见性与已渲染键不一致（或 `mStatus` 与 `GetBuildingStatus()` 不一致）时调用 `UpdateBuilding()`，无变化不重建。
     - 包装 `BuildingCommon.onEnable`：从塔防返回大厅重新激活地图节点时，若已渲染 `mStatus`/键与 `BuildingData` 不一致则 `UpdateBuilding()`（`COMPLETE → NORMAL` 立即纠正，隐藏封顶大吉与完成多边形、恢复待机 Spine）。
     - 新增全局 `BUILD_INFO.GROWN` 监听（`SCSpiritBuildingExpand` 到达时）：清 `BuildingDiffusionCmp.mIsSending=false` 并刷新按钮，避免早点击 no-op 后点击被永久吞掉。
     - 包装 `BuildingCDMgr.ProcessCD(id)`：若建筑已不在升级中（`!GetIsUpgrading(id)` / `UpgradeEndTime === 0`），只清理定时器并直接返回，不再发多余的 `CSBuildingRefreshV2(id, LEVELUP)`；正常计时结束（`UpgradeEndTime` 非 0 且已过期）仍照常刷新。
  2. `guideGuardTick()`（400ms 定时，`?skipGuideGuard=1` 时关闭）：只调用新增的 `repairStuckGuideState()`（**不调用** `guideIdleGuard()`：中途关闭 `Group-Guide` 根节点会暂停 `Guide` 窗口上的 `scheduleOnce`/tween，导致 105300/5005006 等无可见步骤的引导步骤永久卡死）：
     - 仅在引导当前步骤 **正是 `5005114`** 且等待的 `pop_GuideSelectFangYuTa` 及其它弹窗均未打开、无可见步骤时：74001 已 Lv≥1（`OpenBuilding` case 129 永远无法再打开该弹窗）持续 ≥2s 即清理引导状态（`IsGuiding()` 同步读取 `Guide.IsGuiding()` 或回调式 `CommonUIInterface.IsGuiding(cb)`，归 false 并清阻塞计数/根层），250ms 后自动 `ShowCommonGuide(50052)` 继续「宗门令→推荐→保存→触发事件2」流程；74001 仍 Lv0 时保留 10s 宽限（避免慢加载误杀正常 50051 弹窗流程），超时才仅清理引导状态。
     - 其他 `view` 等待型引导可能是在等玩家打开界面，不自动关闭（真实输入阻塞仍由 `dismissStuckGuide` 兜底）。
- **未发现 `TaskData.IsTaskShow()` / `GetEntranceTaskId()` 相关缺陷**：`IsTaskShow() = !(GetEntranceTaskId()==0 && !GetCurLimitTaskInfo())`；新号在 32101/32102 可领、32103 未完成以及成长任务 20501–20505 存在时入口必显示，不会隐藏。
- **build tag**：`4.6.3.0-opt17`（`index.html` 的 `harness.js?v=` 同步更新）。

## Batch A/B/C 运行时能力与动态配置（2026-01）

- **HTTP Range 静态服务（`serve.js`）**：`GET`/`HEAD` 静态文件返回 `Accept-Ranges: bytes`；支持 `Range: bytes=start-end`、`bytes=start-`、`bytes=-suffix`，命中返回 `206 Partial Content` + `Content-Range` + `Content-Length`（Range 请求绕过 Brotli/Gzip 压缩，直接按原字节流式返回）；非法/越界/多段范围返回 `416` 且带 `Content-Range: bytes */<total>`；`304 Not Modified` 同样保留 `Accept-Ranges`。
- **动态运行时配置（`GET /runtime-config.json`）**：`serve.js` 下发 `{ apiBase, adminUrl, wsPort }`：
  - `wsPort` 取 `ZH_SERVER_PORT`（默认 `5300`）；
  - `apiBase` 取 `ZH_API_BASE`，否则 `http://<当前访问主机名>:<wsPort>`；
  - `adminUrl` 取 `ZH_ADMIN_URL`，否则 `http://<当前访问主机名>:<wsPort>/admin`（真实管理后台由服务端主端口 `/admin` 提供，API 位于 `/api/admin/*`）；
  - 静态服务端口支持 `ZH_WEB_PORT`（默认 `8088`）及 `--port` 覆盖；非 GET/HEAD 请求访问 `/runtime-config.json` 返回 `405`。
- **后端地址动态解析与设置界面（`auth.js`）**：移除硬编码 `5300`，按优先级解析后端地址：**URL `?api=...` → `localStorage['zh_api_base']` → 启动时 `fetch('/runtime-config.json').apiBase` → 默认 `http://<当前主机名>:5300`**。登录面板与游戏内账号胶囊均新增「服务器设置」（弹窗查看/修改/保存/重置后端地址并写入 `localStorage`）和「管理后台」快捷入口（新窗口打开 `adminUrl`）；WebSocket 端口同步跟随运行时配置/后端地址，自动恢复会话（`__zhAuthReady`）不会因异步读取配置而中断。
- **仙门与跨服运行时（Batch A/B）**：服务端已补齐仙门灵池/庆典宝箱/仙门活动（周 Boss/讨价还价/宝库/仙舟）/仙门管理及跨服 GVG/王座/赛季/转服等协议的真实状态、扣费、门槛与越权校验，并持久化落盘；世界地图节点浏览、搜索、行军、采集与战斗结算均为服务端权威实现。
- **本地 IM 聊天**：服务端提供 `/chat` WebSocket 聊天通道及频道/私聊历史协议处理，可本机多账号聊天。
- **自动化验证**：运行 `node ../server/test_web_runtime.js` 可自动起随机空闲端口的 `web/serve.js`，覆盖静态 200/HEAD、Range 206（前缀/中间/开放/后缀）、416、`/runtime-config.json` 环境变量覆盖，以及 `auth.js` 的 URL/localStorage/runtime/默认地址解析优先级与 `node -c` 语法检查。
