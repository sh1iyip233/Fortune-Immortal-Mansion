# 造化仙府（Fortune Immortal Mansion）本地服务端 + 网页运行版

微信小游戏《造化仙府》的协议复刻本地服务端与浏览器运行环境（学习/研究用途）。

## 目录结构

| 目录 | 说明 |
| --- | --- |
| `server/` | Node.js 多账号本地服务端（WebSocket 5300，protobuf + XOR 分帧），见 [server/README.md](server/README.md) |
| `web/` | 浏览器运行版（`wx` shim 运行时 + 登录门禁），见 [web/README.md](web/README.md) |
| `client_nologin/` | 去掉微信 SDK 登录、直连本地服务端的客户端副本，见 [client_nologin/README_PATCH.md](client_nologin/README_PATCH.md) |
| `proto/` | 从客户端提取的协议定义（`messages.proto`、`registry.json`） |
| `tools/` | 解包、协议提取、补丁等辅助脚本 |
| `unpacked/` | 解包后的原始小游戏客户端 |
| `wxapkg/` | 原始 wxapkg 分包 |
| `config_cdn/` | 官方 CDN 配置包（`config4.6.3.0.bin`） |

> `server/data/`、`server/logs/`（存档、账号、日志）与浏览器配置目录不入库，首次启动服务端会自动创建。
> 服务端与网页版默认使用 `D:/造化仙府` 作为工作目录，放到其他路径时需调整脚本内的绝对路径。

## 快速开始

```bash
# 1. 启动本地服务端（ws://127.0.0.1:5300/ws）
cd server
npm install
node index.js

# 2. 启动网页静态服务（http://127.0.0.1:8088/）
cd ../web
node serve.js
```

浏览器打开 `http://127.0.0.1:8088/`，注册/登录后即可进入游戏。

协议冒烟测试：

```bash
cd server
node test_client.js
```
