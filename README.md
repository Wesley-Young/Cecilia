<div align="center">

<img src="./build/icon.png" alt="Cecilia" width="128" height="128" />

<h1>Cecilia</h1>

**Your favorite desktop IM, optimized.**

Built on [@acidify/core](https://github.com/LagrangeDev/acidify) and :electron:

[QQ 群](https://qm.qq.com/q/RCcGH6JMEW) | [Telegram](https://t.me/WeavingStar)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/preview-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/preview-light.webp" />
  <img alt="Cecilia" src="./docs/preview-light.webp" width="880" />
</picture>

</div>

## 架构

Cecilia 由两部分组成：

- **桌面客户端**：负责界面展示、窗口与托盘，以及客户端本地的媒体缓存、文件下载等。
- **账号服务端**：与 Electron 无关，负责 QQ 协议连接、会话与设置、SQLite 消息库与多账号隔离。

默认以**本机模式**运行，账号服务端作为子进程随客户端启停并通过 `MessagePort` 通信；也可切换为**远程模式**，将账号服务端独立部署在服务器上保持常驻在线，由桌面客户端通过单连接 HTTP/2（CBOR + Bearer Token）远程接入。

## 使用

从 [Releases](https://github.com/Wesley-Young/Cecilia/releases) 下载对应平台的安装包（支持 macOS Apple Silicon 与 Windows x64）。应用内置自动更新，未登录时也可点击登录页底部的版本号手动检查更新。

### 配置账号

首次启动时在登录界面添加账号，填写 QQ 号、Lagrange V2 签名服务的地址和 Token，并选择协议版本（`@acidify/core` 内置的 AppInfo）。之后可在登录界面或「设置 → 账号」中修改当前账号的签名服务与协议版本；不同账号的数据按 QQ 号独立隔离，可随时添加、切换或删除。

## 远程部署

如果希望账号在服务器或 NAS 上持续在线、后台同步消息，可部署独立的无头服务端 `cecilia-server`，再在桌面端登录页顶部切换至「远程」（或在「设置 → 通用」中切换运行模式），填入服务端地址与访问 Token 即可连接。

### Docker（推荐）

镜像发布在 GitHub Container Registry（支持 `linux/amd64` 与 `linux/arm64`）：

```bash
docker run -d --name cecilia-server --restart unless-stopped \
  -p 4422:4422 \
  -v cecilia-data:/data \
  -e CECILIA_SERVER_TOKEN="替换为你的随机强密钥" \
  ghcr.io/wesley-young/cecilia-server:latest
```

### 常用环境变量与参数

服务端同时支持环境变量与命令行参数：

| 环境变量                               | CLI 参数                   | 说明                                                                                 |
| -------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------ |
| `CECILIA_SERVER_TOKEN`                 | `-t, --token`              | 客户端接入鉴权用的 Bearer Token；绑定非回环地址时必须设置                            |
| `CECILIA_SERVER_HOST`                  | `-H, --host`               | 监听地址（容器内默认 `0.0.0.0`，直接运行默认 `127.0.0.1`）                           |
| `CECILIA_SERVER_PORT`                  | `-p, --port`               | 监听端口，默认 `4422`                                                                |
| `CECILIA_DATA_DIR`                     | `-d, --data-dir`           | 数据目录，存放账号配置、SQLite 数据库、加密凭据与日志（容器内默认 `/data`）          |
| `CECILIA_MASTER_KEY`                   | `--master-key`             | 可选，用于加密服务端凭据（如签名 Token）的主密钥；未设置时自动生成并持久化在数据目录 |
| `CECILIA_TLS_CERT` / `CECILIA_TLS_KEY` | `--tls-cert` / `--tls-key` | 可选，PEM 证书与私钥路径；同时提供时启用 HTTPS/H2，否则以明文 HTTP/2（`h2c`）运行    |

> 暴露到公网时建议直接配置 TLS 证书，或置于支持 HTTP/2 的反向代理（如 Caddy、Nginx）之后。内网使用自签名证书时，可在客户端远程连接配置中开启「跳过 TLS 证书校验」。若客户端与服务端协议版本不兼容，请将两端更新至匹配版本。

### 直接通过 Node.js 运行

需要 Node.js 24.13+：

```bash
pnpm install
pnpm build:server
node out/server/index.mjs --host 0.0.0.0 --port 4422 --token "替换为你的随机强密钥"
```

## 开发

需要 Node.js 24.13+ 和 pnpm 12。

```bash
pnpm install
pnpm dev:mock        # 使用模拟账号，不需要登录
pnpm dev             # 使用真实账号
pnpm dev:remote:mock # 启动本地无头服务端（模拟账号）并通过 HTTP/2 接入
pnpm dev:remote      # 启动本地无头服务端（真实账号）并通过 HTTP/2 接入
```

在国内网络下，Electron 的二进制需要通过代理下载：

```bash
ELECTRON_GET_USE_PROXY=1 GLOBAL_AGENT_HTTPS_PROXY=http://127.0.0.1:7890 pnpm install
```

开发时常用的环境变量：

| 变量                 | 说明                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `CECILIA_MOCK`       | 设为 `1` 时使用模拟账号                                                                            |
| `CECILIA_HOME`       | 数据目录；设置后不影响已安装的应用                                                                 |
| `CECILIA_REMOTE_URL` | 启动时强制连接到指定的远程服务端地址（可配合 `CECILIA_REMOTE_TOKEN`、`CECILIA_REMOTE_INSECURE=1`） |

### 检查与构建

```bash
pnpm typecheck
pnpm lint
pnpm build        # 构建桌面客户端
pnpm build:server # 构建独立无头服务端（out/server/index.mjs）
```

## 插件开发

Cecilia 提供基于 `@acidify/cecilia-plugin-sdk` 的外部插件系统，主要特性：

- **界面与消息扩展**：自定义消息渲染、链接预览、输入框工具栏与触发菜单、消息收发钩子、右键菜单、命令面板与快捷键、聊天侧边栏和独立导航页，复用宿主 React 运行时与主题化 UI 组件。
- **主进程与系统能力**：按最小权限声明接入桌面通知拦截、托盘与应用菜单、隔离存储与加密凭据、网络请求，以及主/渲染进程间插件 RPC。
- **低门槛开发与分发**：支持纯 CSS 样式插件与声明式配置表单（`configSchema`）；内置 Vite 打包插件，支持开发者模式本地目录热重载与 `.zip` 拖放安装。

详细的 API、清单规范与打包流程已整理为 Agent Skill（[`skills/cecilia-plugin-dev`](./skills/cecilia-plugin-dev)），安装后可直接让 AI 协助开发插件，也可直接作为参考文档阅读：

```bash
npx skills add Wesley-Young/Cecilia
```

完整示例见 [`examples`](./examples)。

## See Also

- [Yogurt](https://acidify.ntqqrev.org/yogurt/start) - 基于 Kotlin Multiplatform 的 Milky 协议端框架，原生支持 Windows / macOS / Linux
