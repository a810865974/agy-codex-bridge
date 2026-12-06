# AGY Codex Bridge

一个专为 **Google Antigravity** 设计的**省 Token、高可靠**本地桥接插件：由 Gemini 负责高层编排与审查，将具体编码、重构或只读评审任务通过 `codex app-server --stdio` 派发给本机官方 **OpenAI Codex** 执行，并内置 **L0 摘要卡片**、**零侵入增量 Diff**、**本地校验自愈**、**零 Token 额度熔断器** 与 **Phase 2 侧边栏可视化监控面板（Codex Monitor）**。

---

## 核心特性

- **L0 摘要卡片（`<= 3000` 字符）**：Antigravity 仅接收高密度决策摘要（状态、轮次、`numstat` 变更统计、校验结果、工件路径），完整 Patch（`git diff -U1 -w`）与全量日志落盘到 `.codex-runs/`，按需切片读取，避免上下文爆炸。
- **零侵入增量 Diff**：每轮通过临时 `GIT_INDEX_FILE` + `git write-tree` 计算 `round_N-1 -> round_N` 精确增量差异（自动过滤 lockfile 与构建产物），绝不污染用户的 Git Index 或 `HEAD`。
- **本地 Verify 与去重自愈（`auto_heal`）**：在本机直接运行 `verify_cmd`（如 `npm test`），失败时清洗 ANSI/进度条噪音、提取错误哈希，自动将精简报错回喂同一 Codex 线程修复 1 轮，且对重复失败哈希自动去重熔断。
- **窗口自适应四态额度熔断器（`QuotaGuard`）**：
  - 零模型 Token 调用 `account/rateLimits/read`，动态兼容**单周额度**（如 `primary=10080, secondary=null`）与**双窗口额度**（`5h + week`）。
  - 支持 `GREEN` / `YELLOW` / `RED` / `UNKNOWN` 四态熔断：`YELLOW` 自动降档（`ultra -> high`、`high -> medium`）并限制串行 Worktree；`RED` 直接拦截写操作并给出终端接管命令；24 小时消耗速率超 `40%` 触发 `24h-burn` 预警；瞬态读取失败使用短重试 TTL 并在保留窗口内维持 `RED` 保护。
- **Phase 2 侧边栏监控面板（`Codex Monitor`）**：
  - 基于 MCP Apps（SEP-1865）构建单文件自包含 HTML（无外链、符合默认 CSP），支持 Antigravity 侧边栏 `+` 菜单与左侧全局导航栏打开。
  - **默认中文界面，支持右上角一键切换 `EN` / `中文`**，实时展示额度熔断状态、各窗口剩余百分比进度条、当前会话任务与取消操作、工件文件侧边栏预览以及 24 小时遥测记录。
- **Windows Codex Desktop 自动探测**：按 `CODEX_BINARY_PATH` -> `PATH`（自动跳过不可访问的 `WindowsApps` 存根）-> `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`（按最新修改时间选取）自动发现可用二进制，Windows 开箱即用。

---

## 环境要求

- **Node.js** `>= 20.0.0`
- **Git**（用于计算增量 Diff 与可选的独立 `worktree` 隔离）
- **OpenAI Codex**（本机已登录的 Codex CLI，或 Windows Microsoft Store 版 **Codex Desktop**）
- **Google Antigravity**（Desktop / IDE / CLI）

---

## 安装说明

### 1. 克隆并构建

```bash
git clone https://github.com/a810865974/agy-codex-bridge.git
cd agy-codex-bridge
npm install
npm run build
```

### 2. 一键安装到 Antigravity 插件目录

运行内置安装脚本（自动安装到 `~/.gemini/config/plugins/agy-codex-bridge`）：

```bash
npm run install-plugin
```

*如果你正在二次开发此插件，可使用 `--link-deps` 复用仓库内的 `node_modules`（避免每次同步复制依赖）：*

```bash
npm run install-plugin -- --link-deps
```

> **Windows 重要提示**：Antigravity 插件扫描器会跳过顶层的 Windows 目录 Junction/符号链接。`install-plugin` 会自动创建**真实目录**并复制 `plugin.json`、`mcp_config.json`、`rules/`、`dist/` 等运行文件，因此无需手动建顶层软链。

### 3. 在 Antigravity 中启用

安装后 Antigravity 会自动发现该插件（可在插件管理页查看开关状态）；如果此前已有旧版本 MCP 服务在运行，请在 **MCP Servers** 设置中重启 `agy-codex-bridge_codex`（或重启 Antigravity）。

---

## 完整技能与工具说明

插件启用后会挂载 **1 份内置 Agent 规则** 与 **8 个 MCP 工具**（其中 5 个对模型可见，3 个仅供监控面板 UI 内部调用）：

### 1. 内置 Agent 规则（`rules/AGENTS.md`）

1. **派活必传 `anchors` 与 `verify_cmd`**：编排层先定位相关文件与行号范围再交给 Codex，减少 Codex 重复扫库消耗；同时传入 `verify_cmd` 由本地零 Token 验证并触发最多 1 轮自动自愈。
2. **优先信任 L0 摘要卡片**：若 `verify` 通过且 `numstat` 符合预期，直接基于 L0 卡片下结论；仅在需要排查细节时用 `read_file(StartLine, EndLine)` 切片查看 `.codex-runs/` 下的 Diff 或日志。
3. **遵守 `[quota]` 熔断与异步等待规范**：`YELLOW` 时预期降档与串行化；`RED` 时停止重试写任务并向用户展示重置时间与 `[takeover]` 命令；`async: true` 任务统一用 `codex_status(action="wait")` 阻塞等待，禁止循环轮询 `peek`。
4. **按策略自动派发**。用户明确指定执行方式时优先遵循用户指示。自动派发前调用零模型 Token 的 `codex_quota`（额度缓存 20 秒），根据 `policy`、`effort`、`worktree` 和熔断状态执行。熔断状态为 `RED` 时，由 Antigravity 直接处理自动路由的编辑任务。预计超过 2 分钟的派发任务使用 `async: true`，并通过 `codex_status(action="wait", timeout_sec=150)` 等待。

### 2. 模型可调用工具

| 工具名 | 作用 | 主要参数 |
| :--- | :--- | :--- |
| `codex_dispatch` | 向本地 Codex 派发编码、重构或评审任务 | `task`（必填）、`cwd`、`anchors`（`[{path, lines?, note?}]`）、`verify_cmd`、`auto_heal`（`0 \| 1`）、`effort`（`low \| medium \| high \| ultra`）、`sandbox`（`read-only \| workspace-write \| full-access`）、`worktree`、`async`、`timeout_sec`、`model` |
| `codex_whip` | 在已有 Codex 线程上追问或发送返修指令（受最大返修轮次与熔断器限制） | `thread_id`（必填）、`feedback`（必填）、`verify_cmd`、`effort`、`force`、`timeout_sec` |
| `codex_status` | 阻塞等待、查看快照或取消异步 Codex 任务 | `job_ids`（必填数组）、`action`（`wait \| peek \| cancel`，默认 `wait`）、`timeout_sec` |
| `codex_quota` | 零模型 Token 读取本地 Codex 额度、重置时间、熔断状态、派发策略与偏好 | `refresh`（可选布尔值，强制跳过 20s 额度缓存刷新） |
| `open_codex_monitor` | 打开 Phase 2 **Codex Monitor** 可视化监控面板（同时注册 `aux_pane` 与 `global` 入口） | `refresh`（可选布尔值；支持 `{}` 空参数打开） |

### 3. UI 专属工具（`visibility: ["app"]`）

- `codex_monitor_refresh`：供监控面板右上角 **刷新** 按钮调用，拉取最新额度、会话任务与 24 小时遥测数据。
- `codex_monitor_cancel_job`：供监控面板对运行中任务执行 **取消** 操作。
- `codex_monitor_set_settings` 接收可选的 `dispatchMode`、`defaultEffort`、`isolateWorktree` 和兼容旧版的 `autoDispatch`，保存设置并返回更新后的监控面板数据。

---

## 使用说明与典型示例

### 场景 1：检查额度（零 Token）

在 Antigravity 对话中直接询问：
> “检查当前 Codex 额度和熔断状态”

插件会调用 `codex_quota`，返回类似如下的精简状态：
```text
[quota] week=99% (reset 12-13 13:04) | guard=GREEN
plan=plus | reset_credits=0 | policy=auto | effort=auto | worktree=OFF
```

### 场景 2：带锚点与本地校验派发修改任务

当任务符合自动派发规则或你明确要求使用 Codex 时，Agent 会附带 `anchors` 和 `verify_cmd` 调用 `codex_dispatch`。

- 传入精准文件路径与行号（如 `src/quota-guard.ts#L19-136`）
- 传入验收命令（如 `npm run typecheck && npm test`）
- 结束后你只需看返回的 L0 摘要卡片；若有进一步调整要求，Agent 会用 `codex_whip` 在同一 `thread_id` 上继续微调。

### 场景 3：长任务异步派发

当任务耗时较长（如超过 2 分钟）时，建议在 `codex_dispatch` 中设置 `async: true`，随后通过 `codex_status(job_ids=["..."], action="wait", timeout_sec=150)` 分段等待完成，避免单次 MCP 调用超时。

### 场景 4：使用 Codex Monitor 监控面板

1. 在 Antigravity 侧边栏右上角 **`+`** 菜单或左侧全局导航栏中点击 **Codex Monitor**（或在对话中让 Agent 调用 `open_codex_monitor`）。
2. 面板默认以**中文**显示，点击右上角 **`EN` / `中文`** 可实时切换语言。
3. 支持直接查看熔断级别、各窗口剩余额度与重置时间、24 小时消耗趋势、取消运行中任务，以及点击工件链接在侧边栏打开 Diff/日志。
4. 在 **额度熔断器** 面板中选择派发策略、默认推理强度和默认 Worktree 隔离。设置自动保存，重启后仍然生效。

#### 派发策略

| 模式 | 行为 |
| :--- | :--- |
| 智能自动（`auto`，默认） | Antigravity 处理 1–2 个文件的小改、文案、CSS 或配置。Codex 处理涉及 3 个及以上文件、新功能或模块、重构、复杂逻辑或并发，以及需要 `verify_cmd` 验证多个用例的任务。额度为 `YELLOW` 时仅派发工作量较大的编码任务。 |
| 全编程交给 Codex（`all_code`） | 所有代码和测试的编写与修改都交给 Codex，包括单文件改动。纯问答和非代码文档由 Antigravity 处理。 |
| 仅只读审查（`review_only`） | Antigravity 直接修改代码，复杂改动完成后自动附带文件锚点交给 Codex 只读审查。 |
| 关闭自动（仅手动）（`off`） | Antigravity 直接处理，仅在用户明确要求时派发给 Codex。 |

#### 派发偏好

- **默认推理强度**可选自动（`auto`，默认）、低（`low`，省额度）、中（`medium`）或高（`high`）。选择具体档位后，派发时会传入该 `effort`。用户指定的档位优先，额度熔断器仍可降档。
- **默认 Worktree 隔离**默认关闭。开启后，写入任务会传入 `worktree: true`，在独立 Git worktree 中执行。额度为 `YELLOW` 时，Worktree 任务按串行限制执行。

---

## 配置与环境变量

- **`CODEX_BINARY_PATH`**：手动指定 `codex` 可执行文件绝对路径（最高优先级，覆盖自动探测链）。
- **`CODEX_MONITOR_HTML`**：开发 UI 时可指向自定义的 `monitor.html` 路径，重新打开面板即可热加载。
- 派发策略与偏好默认保存到 `~/.gemini/config/codex-bridge-settings.json`，可通过环境变量 `CODEX_BRIDGE_SETTINGS_PATH` 指定其他路径。设置文件缺失或无法读取时，使用智能自动、自动推理强度和关闭 Worktree 隔离。旧版设置中的 `autoDispatch: false` 会映射为关闭自动。
- **`.codex-worktree.json`**：放在目标项目根目录，启用 `worktree: true` 时可配置需要复用（软链/Junction）的目录（如 `node_modules`），避免每个 worktree 重复安装依赖。
- **本地遥测文件**：默认记录于 `~/.gemini/config/codex-bridge-telemetry.jsonl`，用于计算 24 小时运行次数与额度消耗速率。

---

## 开发与测试

```bash
npm run typecheck   # TypeScript 严格类型检查
npm run build       # 打包服务端 dist/mcp-server.mjs 与单文件 UI dist/monitor.html
npm test            # 编译并运行全部单元测试（node:test）
```

### 目录结构

```text
agy-codex-bridge/
├── plugin.json                 # Antigravity 插件清单
├── mcp_config.json             # MCP Server 启动配置
├── rules/AGENTS.md             # 派活与 L0 卡片消费规范
├── scripts/
│   ├── build-ui.mjs            # 单文件 MCP App HTML 打包脚本
│   └── install-plugin.mjs      # 一键安装到 ~/.gemini/config/plugins/
├── src/
│   ├── binary-discovery.ts     # Codex 二进制探测（兼容 Windows Desktop）
│   ├── codex-rpc.ts            # codex app-server --stdio JSON-RPC 2.0 客户端
│   ├── quota-guard.ts          # 窗口自适应四态熔断器与缓存合并
│   ├── workspace-runner.ts     # 零侵入 GIT_INDEX_FILE Diff 与 Worktree 管理
│   ├── verify-digest.ts        # 本地校验、噪音清洗、错误哈希与 L0 卡片生成
│   ├── telemetry.ts            # 本地 JSONL 遥测与 24h 消耗统计
│   ├── mcp-server.ts           # MCP 工具与 UI 资源注册入口
│   ├── types.ts                # 核心类型定义
│   └── ui/
│       ├── monitor-app.ts      # Codex Monitor 前端逻辑（含 zh/en 语言包）
│       └── monitor.css         # 响应式浅/深色主题样式
└── tests/                      # 单元测试（binary-discovery / quota-guard / verify-digest）
```

## License

[MIT](./LICENSE)
