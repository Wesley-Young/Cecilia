# 开发约定

## 项目

- Cecilia 是基于 `@acidify/core`（Kotlin/JS）的桌面 IM 客户端，使用 PC 协议登录。
- 技术栈：Electron + electron-vite、pnpm v12、TypeScript 7（只做类型检查）、Biome；业务逻辑是 `@fraqjs/kernel` 插件，数据库用 `@fraqjs/plugin-kysely`（`node:sqlite` + Kysely）；界面用 React、TanStack Query 和 HeroUI v3（Tailwind v4），不引入其他 UI 框架。`@acidify/core`、`@fraqjs/*`、Kysely 和 Electron 锁定精确版本。
- 代码注释和标识符用英文，界面文案用中文。
- 只在开发者要求时修改 `README.md` 和 `AGENTS.md`。实现变了不需要改 `AGENTS.md`；觉得某条约定需要增改时，先问开发者。
- `skills/` 中的技能文档聚焦方法论、选型思路、设计品味、隐性运行时约束与源码/类型真源索引，不事无巨细罗列可从源码或 `.d.ts` 直接查到的 API 签名与参数表，避免随实现演进漂移。

## 进程与目录

- 主进程（`src/main/`）负责桌面外壳与本机资源：窗口、`app://` 协议、账号进程管理、safeStorage、扩展宿主，以及客户端本地的媒体缓存与解码（系统表情包、收藏表情图片、语音解码缓存、远端图片暂存）和文件下载。`app.ts` 是唯一的组装入口，kernel 插件在 `plugins/` 中，内置应用扩展的主进程入口在 `extensions/` 中。
- 每个账号一个 utilityProcess（`src/account/`）。`index.ts` 是 Electron utilityProcess 入口，调用 `@acidify/cecilia-core/app` 的 `createAccount` 并安装 `RpcPlugin`；`control.ts` 定义它与主进程之间的控制消息。
- `packages/core/`（`@acidify/cecilia-core`）：与 Electron 无关的业务插件、领域模型、`createAccount` 组装入口、`ProfileStore` 与状态追踪，运行在账号进程或独立服务端的 `ChatContext` 中；`packages/rpc/`（`@acidify/cecilia-rpc`）：core tRPC 路由、MessagePort 传输与 HTTP/2+CBOR 线协议及控制面协议；`packages/server/`（`@acidify/cecilia-server`）：独立无头 HTTP/2 daemon 与 CLI。
- 账号侧（`src/account/`、`@acidify/cecilia-core`、`@acidify/cecilia-rpc`、`@acidify/cecilia-server`）只持有协议与权威状态：QQ 连接、会话与设置、SQLite 数据库、轻量元数据索引、发送中临时媒体，以及签发临时 CDN URL；不做客户端媒体二进制缓存、语音解码、表情包解压或系统目录文件下载。主进程的媒体与文件下载直连 CDN，不走 `NetworkService` 代理。
- `src/renderer/`：沙箱中的页面，不使用 Electron 和 Node API。`views/` 只放页面，页面之间不互相导入；共享界面在 `components/`；内置应用扩展的渲染入口在 `extensions/`；`lib/` 只放数据和工具函数，不依赖界面。
- 依赖只能单向：renderer →（仅类型）main / `@acidify/cecilia-rpc` → `@acidify/cecilia-core` → `@acidify/cecilia-plugin-sdk`（`packages/plugin-sdk/`）；`server` 与 `account` 依赖 `@acidify/cecilia-rpc` 与 `@acidify/cecilia-core`，`main` 仅使用 `@acidify/cecilia-rpc` 客户端协议与 `@acidify/cecilia-core` 的纯模型/配置（不引入 `@acidify/core`）。仓库采用 pnpm workspace（`packages/*`、`plugins/*`），开发与打包通过 `cecilia-source` export condition 直接解析 workspace 包源码。包内离开当前目录时用 subpath imports（`packages/core` 内用 `#core/*`，桌面端用 `#main/*`、`#account/*`，写 `.ts` 后缀）；跨包用 `@acidify/cecilia-*` 子路径导入；渲染进程内部用 `@/`，不写后缀。
- Cecilia 的文件放在 Electron 的 userData 下，不在 home 下建点目录。本地运行时把 `CECILIA_HOME` 设为另一个目录，就不影响已安装的应用。
- 日志经 kernel 的 logger 输出，账号进程的日志转发给主进程写出；日志文件只由持有单实例锁的进程打开。

## Kernel 插件

本节约定 `@fraqjs/kernel` 服务插件（`packages/core/src/`、`packages/rpc/src/` 与 `src/main/plugins/`）；用户可见的应用功能扩展见下一节。

- `@fraqjs/kernel` 和 `@fraqjs/plugin-kysely` 的行为以 fraqjs/fraq 中对应版本的源码为准，`@acidify/core` 以 LagrangeDev/acidify 中对应版本的源码为准。
- 每个插件独占一个目录，统一拆分为 `index.ts`（`definePlugin` 插件定义）和 `service.ts`（带 `static token` 的服务类；无服务类的纯初始化插件可省略 `service.ts`）。插件用 `@acidify/cecilia-core/context`（core 包内用 `#core/context.ts`，账号侧）或 `#main/context.ts`（主进程）的 `definePlugin` 定义，通过 `inject` / `provides` 声明依赖；kernel 按依赖排序，组装入口中的顺序无关紧要。
- 异步准备写在插件的 `apply` 中，启动后才开始的工作写在 `start` 中；资源释放写在服务的 `dispose()` 里，kernel 按 provide 的逆序调用。
- kernel 不支持热插拔：插件在启动前装好，Context 停止后不能重启。
- 不使用构造函数参数属性（`erasableSyntaxOnly`），字段在类中声明后在构造函数里赋值。
- 进程级的配置（数据目录、是否使用 mock）在启动时由主进程读取一次，经组装入口作为插件参数传入；插件不读 `process.env`。需要 Electron 能力的服务在 core 中定义为抽象类，由宿主实现（如 `Secrets`）。
- 每个真实 QQ 号独立存放于 `data/profiles/uin-<qq>/`（账号侧的数据库、登录态、元数据索引与发送缓存，以及主进程侧的收藏表情图片、语音解码缓存与 `downloads.json` 均按 profile 隔离；仅系统表情包共享于 `data/faces/`），账号的添加、切换与删除由主进程的 `AccountHost` 通过停止并重拉账号进程完成，不清空其他账号的数据；单个账号的登录参数存在其数据库的 `cecilia_settings` 中，签名服务与 AppInfo 通过 `AccountService.update` 修改并由 `ChatClient.applySettings` 重建连接（不改 QQ 号、不重启进程）。
- 签名服务 Token 不写入日志；接口只返回是否已设置，不返回它的值。

## 扩展与插件 SDK

- 应用扩展（代码中称 `extension`，界面文案称「插件」）用 `source: 'bundled' | 'external'` 与 `essential: boolean` 正交区分：`essential` 基础扩展始终开启、不受 `--no-plugins` 影响、不在插件设置页展示；可开关的内置扩展与外部扩展由主进程 `ExtensionHost`（`src/main/plugins/extensions/`）统一管理启用态、配置与隔离的缓存/密钥。
- 类型单源：插件契约、清单结构与对外公开的纯领域模型（`Peer`、`Segment`、`ChatMessage`、`Conversation`、`OutgoingContentSegment`、`MessageAlert`、`AccountStatus`、`DisposableBag` 等）全部唯一定义在 `@acidify/cecilia-plugin-sdk`（`packages/plugin-sdk/`），SDK 零业务依赖且不依赖 `@heroui/react`、`@fraqjs/kernel` 或 `zod`。主进程、账号进程与渲染进程只做复导出或扩展内部专用字段（如仅限内置扩展的 `BundledMainExtensionContext`）；发送消息与外部清单的 Zod 校验须在编译期锁定到 SDK 类型，防止漂移。
- 外部插件兼容性由独立整数 `pluginApiVersion`（`manifest.json` 必填 `apiVersion`，当前为 `1`）控制，与 `package.json` 版本号解耦，仅在破坏性 API 变更时递增。
- 外部插件的渲染入口与样式通过 `app://cecilia/ext-plugins/<id>/*` 提供（不占用 `/extensions/`，避免与 Vite 开发期加载 `src/renderer/extensions/*` 冲突）。外部插件不重复打包 React 与 TanStack Query，通过 `globalThis.__CECILIA_SDK__` 复用宿主运行时与主题化 UI 桥接（`@acidify/cecilia-plugin-sdk/ui`，在 `components/ExtensionUiBridge.tsx` 中实现并由 `main.tsx` 注入，保持 `lib/` 不依赖界面）。
- 外部插件安装走两阶段预览确认（ZIP / 目录校验、`manifest.json` 校验、路径越界与符号链接检查、主进程代码高风险警示），安装落盘于 `data/plugins/`，主进程入口启动受 `data/plugin-guard.json` 崩溃保护；开发期 `src/renderer/extensions/` 支持 Vite HMR 原地重载（跳过外部插件动态模块）。

## 数据边界

- `@acidify/core` 的 Kotlin 对象只出现在 `packages/core/src/acidify/`，由 `mapper.ts` 转成 `packages/core/src/model/` 中的普通数据；对插件公开的纯领域类型由 `@acidify/cecilia-plugin-sdk/model` 唯一定义、`@acidify/cecilia-core/model/*` 复导出并补充内部辅助函数。其他模块只用领域模型和 `ChatClient`。
- uin、seq、时间在领域模型中是 `number`；只有超过 2^53 的值（如 messageUid）才用 `string`。
- `ChatClient` 有两个实现：`acidify`（真实账号）和 `mock`（开发用），组装时二选一。
- 事件只在 `ChatEvents` 中声明：`client/*` 是服务器报告的原始变化，`contacts/*` 和 `store/*` 是插件处理后的结果，界面只跟随后者。
- 表结构在插件的 `apply` 中用 `kysely.schemas.register()` 注册，由 plugin-kysely 在 `start` 时迁移。改表结构时新增迁移，不改已有的迁移。
- 数据库查询与迁移一律优先使用 Kysely DSL（包括条件聚合 `filterWhere`、`case`/`coalesce`、`unionAll`、带排序方向的索引 `.columns(['time desc', ...])` 等），仅在 Kysely 无法表达的 SQLite 专有语法（`PRAGMA`、FTS5 虚表与 `MATCH`/命令写入、触发器、递归 CTE 跳跃扫描、`VALUES` 表值构造器）或必须使用字面量谓词的 SQLite 局部索引定义与查询时才使用 `sql` 模板。
- 除数据库迁移外，任何新增的数据或配置迁移逻辑都须在注释中注明引入原因、版本和日期，便于后续评估清理。
- 用到某个模块的表时，`import type {} from` 声明这些表的文件（`declare module '@fraqjs/plugin-kysely'`），否则界面推导出的类型会丢失。

## TypeScript 与类型

- 避免冗余类型标注，依赖 TypeScript 推导：局部变量与类字段的初始值已能精确推导时（基础字面量、已定型调用、`Promise.resolve()`、展开已有同类型变量如 `{ ...current, field }`）不重复标注；但**新构造对象字面量**保留显式标注以触发多余属性检查，无初始值、需要扩宽（`null`/`undefined`/`[]`/`{}`/联合字面量）或需提供向下上下文推导时保留标注。
- 回调直接传给已有上下文类型的高阶函数、事件监听或 JSX 属性时不重复标注参数类型；但 `.catch((error: unknown) => ...)`、`JSON.parse` 结果及 `any` 边界（如 `String.replace` 回调、无类型事件）须保留向 `unknown` 或具体类型的收窄。
- **保留**导出函数、跨模块与 Service 公共方法、抽象/接口实现、递归函数、重载以及对外包（`@acidify/cecilia-plugin-sdk` 等）导出入口的显式返回类型，稳住 RPC 边界与 `.d.ts` 输出；**省略**文件私有辅助函数、`private` 方法与组件内部非递归 helper 上可精确推导的返回类型（返回裸 `new Promise((resolve) => ...)`、需触发新对象字面量多余属性检查或刻意以 `readonly T[]` 防止内部误改的除外）。
- 泛型实参可由入参或上下文推导时不重复写（如 `useState`、`useMemo`、`new Set`、`queryClient.getQueryData`）；React 19 下 `useRef<T>(null)` 与 `useRef<T>(undefined)` 本身即返回可变 `RefObject<T | null>` / `RefObject<T | undefined>`，统一不再手写多余的 `| null` / `| undefined`。不写恒等 `as T` 断言，仅在 TS 无法自动收窄时（如 `Number.isInteger` 非 type predicate）保留。
- 类型声明保持单源与克制导出：不跨层手工镜像已有权威类型，优先复用 `@acidify/cecilia-model`、`@acidify/cecilia-plugin-sdk`、`@acidify/cecilia-core/model/*`、`CoreOutputs`/`CoreInputs`、`ShellOutputs`/`ShellInputs` 或 `z.infer`，消除无架构边界作用的纯透传别名；仅当类型被外部导入或出现在本文件**导出符号**（函数、组件、类、常量、导出类型）的参数、返回值、Props 或字段签名中时才 `export`，纯内部类型不导出，不留死导出与死复导出。

## RPC

- 账号与协议功能走 core router（`packages/rpc/src/`，经主进程转交给窗口的 MessagePort），涉及外部资源时只提供元数据与临时 URL；桌面外壳、扩展宿主、本机媒体缓存/解码与文件下载走 shell router（`src/main/shell-rpc.ts`，走 `app://`）。
- 远程部署通过主进程托管的单连接 HTTP/2（CBOR 帧）复用 core router 与控制面，窗口侧仍走主进程桥接的 MessagePort；同一能力可同时保留本地同机快路径与远程慢路径（如文件上传）。
- 远程协议兼容性由独立整数 `h2ProtocolVersion`（`x-cecilia-protocol`）控制，与 `package.json` 的应用版本号解耦：仅在对 core router 签名、控制面路由、事件结构或线协议做破坏性变更时递增，新增可选字段或纯界面/修复改动不递增；服务端鉴权后校验不通过统一返回 `426`，客户端收到后停止自动重连并提示升级。
- preload 只负责转交 port，不暴露任何 API。不使用 `ipcMain`，新增能力一律写成 tRPC 过程；主动通知界面用 subscription。
- shell router（`httpLink` + `fetchRequestHandler`）中带 `.input(...)` 的 `mutation` 顶层 schema 不使用 `.optional()` 或 `.default(...)`（改用必填对象配可选字段，无参数时传 `{}`），避免 `httpLink` 在入参为 `undefined` 时发出空 body 的 JSON POST 触发 `Unexpected end of JSON input`；同时 `protocol` 宿主层对空 JSON POST 请求体兜底为 `undefined`。
- 路由只把校验后的输入交给服务；用户可见的错误抛 `AppError`。
- 渲染进程只通过 `@/lib/rpc` 访问后端；账号进程与主进程推送的变化统一在 `@/lib/cache.ts` 写入查询缓存。

## 渲染进程

- 服务端数据用 TanStack Query 管理，不自己写请求或状态 hooks。
- 按枚举取值的文案表用 `satisfies Record<..., string>` 覆盖全部取值。
- 需要定制 HeroUI 组件时在 `components/` 中组合，不复制或修改组件本身。

## 设计

开发者的指示优先于本节。

- 颜色只用 HeroUI 和 `styles.css` 中的语义变量，不写死色值（二维码需要的白底除外）；配色须兼顾深浅色与全部主题色（浅底高亮用 `bg-accent-soft` / `text-accent-soft-foreground`，避免直接用 `text-accent` 导致黄色等主题对比度不足）。
- 默认使用系统字体（由 `styles.css` 的 `--font-ui` 控制），组件不另设字体。QQ 号、群号、QID、URL、版本号等机器可读的值用 `font-mono`，动态数字与时间用 `tabular-nums`。
- 字体渲染与字重阶梯由 `/appearance.css` 的 `fontStyle`（macOS 下提供 `Cecilia` / `原生` 双风格）统一驱动，组件不直接写 `antialiased` 或写死 `-webkit-font-smoothing`，也不混用局部平滑模式（深色模式下会导致字重层级倒挂）；`styles.css` 的 `body` 基础规则留在 `@layer base`，避免压过 `custom.css` 的 `insertCSS` author 注入。字重按语义分层：高密度列表主名称（会话/联系人/账号/搜索/群文件/群精华条目）、侧栏顶栏昵称与引用/回复作者用 `font-item`（`Cecilia` 为 `500`，`原生` 回落为 `400`）；卡片主标题、按钮、未读角标等结构强调保留 `font-medium`（`500`）；页面/面板/聊天顶栏/设置卡片标题、Markdown 标题与加粗以及消息内 `@提及` 用 `font-semibold`（`Cecilia` 为 `600`，`原生` 映射为 `500`）；不直接使用 `font-bold`，避免 `PingFang SC` 触发伪粗体。
- 通用图标用 lucide。
- 优先使用 HeroUI 组件与项目公共封装：分段切换用 `Tabs`，状态和属性标签用 `Chip`，右键菜单用 `ContextMenu` / `ContextMenuItem`，不手写同类基础控件。
- 信息呈现不准用 `·` 等分隔符简单罗列多个字段，应结合层级与语义，灵活运用间距、换行、图标、`Chip`、键值行等视觉元素组织内容。
- `Chip` 仅用于真正需要视觉锚点的高优先级信号（警示/异常/限制、需行动或明确的单例状态、领域原生徽章如群头衔与 GitHub Issue 标签），克制使用彩色底色；纯背景元信息（来源、分组、类型、纯数字计数、上下文已表达的状态）不套 `Chip`，改用字号与颜色层级、留白、换行或 `12px` 小图标配 `text-muted` 文本呈现，避免在列表与卡片流中高频堆叠胶囊制造视觉噪音。
- 表面与交互状态保持一致：页面卡片用 `rounded-2xl border border-separator bg-surface`，消息流独立卡片无边框并用 `bg-bubble-in shadow-xs`；焦点环统一 `ring-focus`（选中底色上加 `ring-offset`），列表悬停用 `hover:bg-default-hover`，浮层阴影用 `shadow-overlay`。
- 每个界面最多一个主按钮；弹窗取消用 `secondary`，行内次要操作用 `ghost`，危险操作用 `danger` / `danger-soft`，同类卡片内按钮尺寸保持一致。
- 不可恢复的操作要让用户明确确认，每个操作都有可见的结果，但界面变化已直接可见的操作（列表增删改、状态切换、弹窗关闭即生效、手动刷新完成等）不弹 `toast`。仅在操作本身缺乏原位反馈时用中性 `toast(...)`（如跨页/后台生效、下载与保存本地、剪贴板复制、测试结果、上限或冲突提醒；文件发送/上传完成仅在用户已切离当前会话或目录的后台场景下提示）；缺乏行内错误位的失败用 `toast.danger(...)`，可恢复的加载失败统一用 `text-danger` 与 `secondary` 重试按钮。
- 支持浅色、深色与跟随系统。全平台窗口均无原生标题栏，各栏顶部用 `app-drag` 拖动窗口，其中可交互的元素加 `app-no-drag`，右侧面板顶栏需为自定义窗口控制按钮预留空间。
- 界面做减法：标题、标签、按钮能说清的，不再另加说明。只有帮助用户做决定或从错误中恢复时，才加一句说明。

## UX 自查

界面质量靠设计和自查保证，不靠测试。界面改动用 `pnpm dev:mock` 从用户的视角把涉及的流程走一遍：

- 每一屏只有一个明确的主任务和一个主操作。
- 加载、空数据、出错、提交中、校验失败都有处理，状态切换时布局不跳动。
- 键盘可用：焦点顺序合理，对话框打开时聚焦第一个输入框，Enter 提交，Esc 关闭。
- 在最小窗口（760×520）和深色模式下不溢出、不错位；长名称、长消息会截断或换行。
- 把文案读一遍：能删的字删掉，同一个概念始终用同一个词。

## 验证

- 日常验证：`pnpm typecheck`（覆盖 `plugin-sdk`、`core`、`rpc`、`server`、Node 与 Renderer）、`pnpm lint`、`pnpm build`；改动涉及 SDK 或核心/RPC/服务端代码时同时运行 `pnpm build:sdk` 与 `pnpm build:server`。
- 不写测试。
