export interface BilingualText {
  zh: string;
  en: string;
}

export interface DocsFeature extends BilingualText {
  title: string;
  href?: string;
  label?: string;
  code?: string;
}

export interface DocsSection {
  id: string;
  title: string;
  subtitle: BilingualText;
  features: DocsFeature[];
}

export interface ReleaseNote extends BilingualText {
  title: string;
}

export interface ReleaseEntry {
  date: string;
  version: string;
  status: "latest" | "released";
  title: BilingualText;
  notes: ReleaseNote[];
}

export const docsNavigation = [
  { id: "release-notes", label: "Release Notes", zh: "版本说明" },
  { id: "quick-start", label: "Quick Start", zh: "快速入门与初始配置" },
  { id: "caseiq-guides", label: "CaseIQ Guides", zh: "CaseIQ 操作与原生协议" },
  { id: "work-lifecycle", label: "Work Lifecycle", zh: "Work 生命周期" },
  { id: "prompts-files", label: "Prompts & Files", zh: "Prompt 与文件" },
  { id: "runs-sessions", label: "Runs & Sessions", zh: "运行与会话" },
  { id: "automations", label: "Automations", zh: "自动化" },
  { id: "experiments-skills", label: "Experiments & Skills", zh: "实验与技能" },
  { id: "settings-auth", label: "Settings & Auth", zh: "设置与认证" },
  { id: "operations", label: "Operations", zh: "运行维护" },
] as const;

export const releaseNotes: ReleaseEntry[] = [
  {
    date: "2026-12-07",
    version: "Latest changes",
    status: "latest",
    title: {
      zh: "近期源码更新：多会话并行启动（1–5 Session）、模型能力自适应、可折叠工作区、一键更新与全仓安全加固",
      en: "Recent source updates: multi-session launch (1–5 sessions), model capability adaptation, collapsible layout, one-click updates and security hardening",
    },
    notes: [
      {
        title: "App Commit Display & One-Click Update",
        zh: "顶部导航栏与 Settings → App version & updates 实时显示当前运行实例的 Git commit 短哈希与分支，定期（10 分钟缓存，支持手动 Check）检查 `origin/main` 最新提交。检测到新版本时在导航栏高亮提示，并在本机托管后台模式（`npm run background:start`）且处于干净的 `main` 分支、无活跃/排队 Run 时支持一键更新到最新 `origin/main`：后台独立更新进程安全执行 `git merge --ff-only`、依赖变更时自动运行 `npm ci`、执行 Prisma 生成/迁移与生产构建并重启服务，完成后页面自动刷新；若构建失败（且未应用新迁移）自动回退上一干净提交并恢复服务。",
        en: "The top navigation bar and Settings → App version & updates display the running server's Git commit SHA and branch while checking `origin/main` (10-minute cache with manual Check). When newer commits are detected on a clean local `main` checkout running in managed background mode (`npm run background:start`) with no active/queued Runs, one-click Update fast-forwards `main`, runs `npm ci` when lockfiles change, applies Prisma generate/migrate, rebuilds, restarts the background service, and automatically reloads the page—attempting safe rollback and restart if a pre-migration build fails.",
      },
      {
        title: "Multi-Session Launch (1–5 Concurrent Sessions)",
        zh: "New work 启动模式升级为多选 Session 槽位：同一个 Work 可同时启动 1–5 个并发 Session，每个槽位可独立选择 **Copilot CLI** 或 **CaseIQ**，并单独配置模型、Context、Think effort、Agent 及 CaseIQ Support Packs / Case Number。并排视图支持为每个 Session 列独立拖动调节宽度并记住布局（含 **Reset widths** 一键复位），各分栏保留独立队列、输出目录、Terminal Resume 与单发/全发目标选择。",
        en: "New work now supports launching 1–5 concurrent Session slots on a single Work, mixing **Copilot CLI** and **CaseIQ** freely with independent per-session Model, Context, Think effort, Agent, and CaseIQ Support Pack / Case Number settings. Side-by-side multi-session lanes support independent draggable column widths persisted in browser storage (with one-click **Reset widths**), independent queues, isolated result directories, per-lane Terminal Resume, and per-lane or all-session Follow Up targeting.",
      },
      {
        title: "Model-Aware Think Effort & Context Adaptation",
        zh: "结合当前 Copilot 账号的模型目录自动识别每个模型支持的 `Think effort` 档位与 `long_context` 能力：表单中自动禁用当前模型不支持的选项，并在 CLI / SDK / CaseIQ / Automation / Terminal 运行时遇到上游参数拒绝时自动逐级降档 effort 或回退默认上下文重试，不再因不兼容档位直接失败。",
        en: "Model selection reads each model's supported `Think effort` tiers and `long_context` capability from the verified Copilot account catalog, disabling unsupported choices in Work/Automation forms and automatically stepping down reasoning effort or dropping `long_context` on runtime rejection across CLI, SDK, CaseIQ, Automation, and Terminal paths.",
      },
      {
        title: "Collapsible Side Panels & On-Demand CaseIQ Banners",
        zh: "Work 详情顶部工具栏新增左右侧边栏折叠按钮（`PanelLeft` / `PanelRight`），可一键收起左侧导航栏与右侧 Work files 面板为中间对话腾出全部宽度并记住折叠偏好；点击 **Open result files** 时自动展开右侧文件栏。CaseIQ 的 **SupportIQ sign-in** 与 **MCP tool approvals** 横幅默认隐藏，仅在实际需要登录或工具授权时按需显示。",
        en: "Work detail toolbars add left and right panel collapse toggles (`PanelLeft` / `PanelRight`) with persisted state so Session Conversation can reclaim full viewport width (auto-expanding Work files when clicking **Open result files**). CaseIQ **SupportIQ sign-in** and **MCP tool approvals** banners stay hidden while idle/verified and surface only when sign-in or approval is needed.",
      },
      {
        title: "Security, Privacy & Reliability Hardening",
        zh: "全面加固本地优先与企业部署边界：默认模式 Copilot SDK 严格收紧自动批准白名单（禁止 shell 子表达式与自动执行 Git 命令）、全面隔离仓库本地 `.git/config` / `core.worktree` / `extensions.worktreeConfig` / 子模块递归、以 128 位 IPv6/IPv4 CIDR 过滤与 IP 固定代理消除远端 Git SSRF 与 DNS rebinding（可选 `WORKBOARD_ALLOWED_GIT_HOSTS` 白名单）、逐级校验 `.workboard` 防符号链接重定向与随机临时文件原子写入、增强多行 PEM 与 JSONL 密钥脱敏，并启用 SQLite WAL 模式与 SSE 附着追赶合并。",
        en: "Broad security and reliability hardening: strict workspace-bounded SDK auto-approval allowlist (blocking shell subexpressions and automatic `git` execution), repo-local `.git/config` / `core.worktree` / `extensions.worktreeConfig` / submodule-recursion neutralization, 128-bit IPv6/IPv4 CIDR checks plus IP-pinned CONNECT/SSH Git remote guards (`WORKBOARD_ALLOWED_GIT_HOSTS`), segment-by-segment `.workboard` symlink/ACL enforcement with atomic exclusive temp files, bounded multi-line PEM & structured JSONL secret redaction, SQLite WAL mode, and attach-synchronized SSE log catch-up.",
      },
      {
        title: "Available Skills & MCP Tabs",
        zh: "Session Conversation 左侧选项卡新增 **Skills** 与 **MCP**：按当前本机 Work 的活跃 Runtime（普通 Copilot CLI / SDK、CaseIQ 或配对双会话）按需发现并分组展示可用的工作区技能、个人技能（`~/.copilot/skills` 与 `skillDirectories`）、插件技能与 CaseIQ 运行时/支持包技能，以及已脱敏的 MCP 服务（标注传输方式、Windows WAM TSE Bridge 路由状态与 CaseIQ 审批模式，绝不读取或展示密钥/令牌）。支持关键字搜索、配对双会话按 Runtime 筛选、一键复制或点击 **Use in Follow Up** 直接插入输入框并返回对话。",
        en: "The left sidebar of Session Conversation adds **Skills** and **MCP** tabs: lazily discovering and grouping workspace Skills, personal Skills (`~/.copilot/skills` and `skillDirectories`), installed plugins, and CaseIQ runtime/pack Skills alongside sanitized MCP servers (showing transport, Windows WAM TSE Bridge routing, and CaseIQ approval mode without reading or exposing credentials). Filter by keyword or paired Runtime, copy names, or select **Use in Follow Up** to insert directly into the composer and focus Conversation.",
      },
      {
        title: "SupportIQ WAM Bridge & Stop-to-Sign-In",
        zh: "Windows 本机已登录专用 TSE 账号时，CaseIQ 任务执行与个人配置中的 HTTPS SupportIQ 普通 Copilot CLI 自动路由至本地 Windows WAM TSE stdio 桥接器（`scripts/supportiq-mcp-bridge.mjs`）：普通 CLI 保持公司租户 MCP 默认 OneAuth 免登，CaseIQ 与普通 CLI 彻底绕开后台客户端对凭据管理器共享槽位的覆盖冲突，且严格校验受信任 HTTPS 域名白名单、忽略不可信工作区 `.mcp.json` 覆盖；通过 `[>_]` Terminal Resume 打开交互终端遇到 TSE 凭据过期时自动弹出 Windows 官方验证框。同时，Work Board 会在后台定时巡检、Run 启动前以及检查登录状态时，按原子分片组与 LRU 水位线（达到 165 条或 220 KB 自动回收至 100 条 / 125 KB 以下，始终保留最新活跃会话组且绝不读取明文或触碰 GitHub/CLI 主登录与其他通用凭据）自动管理 Windows 凭据管理器空间，防止多目录短期累积触发 `CredWriteW` 错误 8。CaseIQ 需要登录且当前有活跃 Run 时提供一键 **Stop Run & sign in to SupportIQ**；登录进行中自动隐藏顶部重复的 SupportIQ sign-in 横幅，仅保留底部紧凑引导，并消除 `Initializing CaseIQ` 阶段软链短暂重置导致的未验证闪现。共享 OAuth 目录同步关联 `entra-broker-accounts` 与 `entra-broker-cache`。",
        en: "When a dedicated TSE account is signed into Windows Account Manager, both CaseIQ task runs and personal HTTPS SupportIQ CLI configs automatically route through the local Windows WAM TSE stdio bridge (`scripts/supportiq-mcp-bridge.mjs`), keeping corporate OneAuth active in ordinary CLI while bypassing Windows Credential Manager OAuth slot collisions caused by background clients, enforcing strict HTTPS host allowlists, and ignoring untrusted workspace `.mcp.json` overrides; opening `[>_]` Terminal Resume automatically falls back to Windows WAM's interactive TSE prompt if silent renewal fails. Work Board also automatically manages Windows Credential Manager space via background sweeps, pre-Run checks, and status inspections—atomically evicting older LRU Copilot MCP chunk groups down below 100 entries / 125 KB whenever usage reaches 165 entries or 220 KB, while protecting recent active groups, never reading secret blobs, and leaving GitHub, CLI sign-in, and non-Copilot credentials untouched. Active CaseIQ Runs blocking sign-in expose one-click **Stop Run & sign in to SupportIQ**; active sign-in hides the duplicate top SupportIQ banner in favor of the compact bottom callout and suppresses transient junction-reset flicker during `Initializing CaseIQ`. Shared OAuth storage also links `entra-broker-accounts` and `entra-broker-cache`.",
      },
      {
        title: "Per-Session & CaseIQ Terminal Resume",
        zh: "单栏与配对双会话标题栏的 `[>_]` 按钮支持按当前 Session 直接在 Windows Terminal 恢复：Copilot CLI 执行 `copilot --resume=<session>`（配对会话自动附带 `--add-dir` 共享输入目录与配对说明），CaseIQ 通过核验过的 PowerShell 7 与原绑定 `finalHome` 启动原生 CaseIQ 恢复且保留 `CASEIQ` 引擎归属，关闭终端后网页 Follow Up 继续无缝衔接；Raw output 切换改用独立文档滚动图标。",
        en: "The `[>_]` action on both single Works and paired lane toolbars resumes that exact Session in Windows Terminal: Copilot CLI runs `copilot --resume=<session>` (attaching `--add-dir` for the shared input directory and paired instructions when paired), while CaseIQ launches native CaseIQ resume with verified PowerShell 7 and its bound `finalHome` while preserving `CASEIQ` engine ownership for subsequent web Follow Ups; Raw output uses a dedicated scroll-text icon.",
      },
      {
        title: "Saved Prompts in Follow Up",
        zh: "Follow Up 输入框下方 `Add files` 旁新增 **Saved prompts** 悬浮面板，列出用户已保存的 Prompt 模板：点击填入草稿并恢复焦点，点击右侧 `Send` / `Queue` 一键直接发出或入队（已有草稿时支持切换 `Append` / `Replace`），并支持在面板内快速将当前草稿保存为模板或新建模板。",
        en: "**Saved prompts** beside `Add files` in the Follow Up composer lists your saved Prompt templates: click to insert into the draft with focus restored, click `Send` / `Queue` to dispatch immediately (with `Append` / `Replace` when the draft already has text), or save the current draft / create a template inline.",
      },
      {
        title: "Full Assistant Reply Copy",
        zh: "每条 Session AI 回复右下方新增紧凑轻巧的复制栏：点击默认 **Copy** 直接复制干净的 HTML 富文本（同时写入 `text/html` 与 `text/plain`，可直接粘贴到 Outlook / Teams / Word / OneNote 或代码编辑器），旁侧提供 **MD**（原始 Markdown）与 **Text**（去除 Markdown 语法与界面控件的纯文本）。",
        en: "Every Session assistant reply includes a compact bottom-right copy bar: clicking **Copy** copies clean HTML (writing both `text/html` rich text for Outlook/Teams/Word/OneNote and HTML markup), alongside **MD** (raw Markdown) and **Text** (plain text stripped of Markdown syntax and UI controls).",
      },
      {
        title: "Streamlined Work Details & Activity",
        zh: "圆角工具栏随亮/暗主题着色并吸附在全局导航下，将会话视图与当前 Run 分组并突出 Follow Up；复制路径、打开目录、VS Code、Terminal 恢复与归档以精简图标直接排列在工具栏右侧，点击标题旁的 Work details 查看完整名称与元数据而不推移对话。Conversation 两侧分隔线保留留白且支持拖动与键盘调整宽度。连续已结束的工具调用与相邻运行元数据（含中途失败调用）折叠为一条可展开摘要并在摘要标出失败次数，仅执行中的进度保持独立展开。Run 结束时自动刷新 Work files 并高亮新生成文件，点击后高亮自动褪去。",
        en: "A theme-tinted rounded toolbar groups session views and current Run controls while keeping Follow Up prominent alongside direct icon actions for Copy path, Explorer, VS Code, Terminal Resume and archive/restore; Work details beside the title reveals full metadata without shifting messages. Spaced desktop dividers resize and remember side-pane widths with mouse or arrow keys. Consecutive finished tool calls and adjacent runtime metadata—including turns with failed calls—fold into one expandable summary with total failure counts surfaced, while live Running progress stays separate. Work files refreshes automatically when a Run finishes and highlights newly generated files until clicked.",
      },
      {
        title: "CaseIQ Cancellation & Recovery",
        zh: "CaseIQ Run 在受理停止请求前先持久化取消决定，并在核实包装进程身份与退出回执前保留 Session 队列占用（内联等待最多 22 秒，收口中返回 202，未确认退出返回 409）。服务重启先保留受影响 Session 占用，后台最多并发核验两个 Session，不阻塞启动或其他队列。已完成但未写库的 Run 按私有回执在同一事务中补写 Run、实验与 Work 状态且保留日志；缺失结束快照的 Follow Up 在启动前重新采集目录基线。",
        en: "CaseIQ Runs persist stop decisions before acceptance and retain Session reservations until wrapper identity and exit receipts are verified (up to 22s inline wait, 202 while settling, 409 when unconfirmed). Restart recovery reserves affected Sessions and verifies up to two concurrently in the background without blocking startup or unrelated queues. Completed Runs interrupted before DB updates settle atomically across Run, Experiment and Work from verified receipts without clearing logs; Follow Up refreshes unavailable end-state baselines.",
      },
      {
        title: "Paired CLI & CaseIQ Sessions",
        zh: "本机 Windows 支持 Create & Run Both（未运行且无 Automation 的 Work 也可在 Prompt → Run Both Sessions 启动），用同一份 Prompt 与附件同时启动独立的 Copilot CLI 与 CaseIQ Session。Both 并排展示历史并记住分隔线比例（窄屏上下排列并提供 Jump to），Send to both Sessions 同步发送并显示各侧 Accepted / Added to queue 回执；切到单侧标签仅向该 Session 发送。两侧各自拥有独立队列、状态与 `work-results-<CLI-session-id>` 下的子目录，可通过标题栏文件夹图标或 Work files 的 Shared / Copilot CLI / CaseIQ 直接切换。",
        en: "On the local Windows host, Create & Run Both (or Prompt → Run Both Sessions on an unrun Work without Automations) starts independent Copilot CLI and CaseIQ Sessions from one saved Prompt and attachment set. Both shows side-by-side histories with a remembered split (or stacked with Jump to on narrow screens), sending Follow Ups to both with per-lane Accepted / Added to queue receipts; selecting one lane targets only that Session. Each lane keeps its own queue, status and output folder under `work-results-<CLI-session-id>`, accessible from lane folder icons or Shared / Copilot CLI / CaseIQ in Work files.",
      },
      {
        title: "CaseIQ Auth & MCP Approvals",
        zh: "CaseIQ 对话顶部提供默认折叠的 SupportIQ sign-in 与 MCP tool approvals 横幅，需登录时在输入框上方高亮引导 `/mcp auth SupportIQ`（本地认证动作，不发给模型）。Work 详情左侧 MCP configuration 按当前 Work/session 管理工具自动或手动审批，旧 `/mcp` 链接兼容跳转到所属 Work 面板。Settings → CaseIQ MCP defaults 配置新建 CaseIQ 会话的初始默认值（默认对已发现 MCP 开启自动批准，不改写已有配置）；自动批准不代替登录或绕过组织限制。",
        en: "CaseIQ conversations place SupportIQ sign-in and MCP tool approvals in collapsed top banners, highlighting `/mcp auth SupportIQ` above Follow Up when sign-in is required without sending it to the model. Each Work's MCP configuration side tab manages per-Work/session automatic or manual approvals, and legacy `/mcp` bookmarks redirect to the owning Work panel. Settings → CaseIQ MCP defaults configures initial defaults for new CaseIQ sessions (automatic approval initially enabled for discovered MCPs) without rewriting saved configurations, signing in or bypassing policy.",
      },
      {
        title: "Session MCP & Skill Usage",
        zh: "Conversation 左下角新增 Session usage（窄屏位于 Follow Up 上方），按名称汇总当前 Session 跨 Run 与 Follow Up 已记录的 MCP 调用总次数（匹配到失败结果的次数以红色括号标出）及 Skill 调用次数，覆盖尚未加载到画面的更早历史。",
        en: "Session usage in the lower-left of Conversation (or above Follow Up on narrow screens) lists recorded MCP server call counts—with matched failed calls in red parentheses—and Skill invocations across the selected Session's retained history, including unloaded pages.",
      },
      {
        title: "Pending Run Preparation",
        zh: "Work 与 Run 详情在 PENDING 阶段区分排队等待与已观察到的准备步骤（如准备文件、恢复 Session、生成目录快照），快照扫描显示实测文件数与读取字节数，不估算百分比或剩余时间。",
        en: "While PENDING, Work and Run details distinguish queued waiting from observed preparation steps such as preparing Run files, resuming a session, or scanning workspace snapshots with measured files and bytes rather than an invented percent or ETA.",
      },
      {
        title: "CaseIQ Web Runtime",
        zh: "Runtime 新增 CaseIQ：使用用户 Prompt 在原有网页 Create & Run / Execute / Conversation / Follow Up 流程执行，不默认打开 Terminal，不把 CaseIQ 伪装成普通 CLI Agent。原启动器与原生插件/权限保持不变，取消、超时、队列及续跑仍绑定同一 Provider。旧 Terminal 会话单独兼容；Docs 与 Markdown 同源，并如实保留真实认证、模型、案件及遥测验证门槛。",
        en: "CaseIQ joins Runtime and the normal web Create & Run / Execute / Conversation / Follow Up workflow using your Prompt, without opening Terminal or aliasing a plain CLI agent. Its original launcher, plugins and permissions remain intact; cancellation, timeout, queues and continuation preserve the provider. Legacy Terminal sessions remain separate. Source-backed Docs retain explicit real-auth, model, case and telemetry verification boundaries.",
      },
      {
        title: "Precise Conversation Pins",
        zh: "助手输出的段落、标题、列表和代码行右侧新增 Pin；右下方 Pins 按当前 Session 保存到数据库，刷新或换浏览器仍保留。点击定位并高亮精确位置，旧内容直接加载历史片段，可前后翻页或返回最新消息；支持取消 Pin，不改写会话或自动发送。源历史缺失或被改写时显示错误，不跳到其他内容。",
        en: "Pin assistant paragraphs, headings, lists and exact code lines from their right edge. The lower-right Pins shelf persists per Session in the database across refreshes/browsers. Click to focus/highlight the exact source, loading a bounded older-history window with adjacent pages or Back to latest. Remove Pins without changing the session or sending; missing/rewritten history reports an error instead of jumping elsewhere.",
      },
      {
        title: "Work File References",
        zh: "Work files 的文件和目录条目右侧新增插入按钮，将完整绝对路径插入 Follow Up 的光标处或替换选区；未记录位置时追加到尾部，并返回 Conversation 聚焦输入框。不上传文件、不自动发送，发送中、草稿锁定及输入法组合输入时禁用，超过 100,000 字符显示错误而不截断。",
        en: "File/folder rows in Work files gain an action to insert the full absolute path at the Follow Up caret/selection, or append without a saved position, then focus Conversation. It does not upload or send. Sending, frozen drafts and IME composition disable insertion; exceeding 100,000 characters shows an error without truncation.",
      },
      {
        title: "Conversation Code Copy",
        zh: "Session Conversation 的代码块右上角提供轻量无边框 Copy 图标：桌面 28px、触屏点击区域 44px，只复制代码正文并保留缩进与换行，成功变为绿色勾号并显示提示，剪贴板失败明确报错。支持 Markdown 代码块及展开的工具代码输出，内联代码和其他页面的 Markdown 不变。",
        en: "Session Conversation code blocks use a compact borderless Copy icon: 28px desktop / 44px touch target. Copy plain code with indentation and line breaks intact; a green check and tooltip confirm success, and clipboard failures remain explicit. Markdown blocks and expanded tool code are supported; inline code and other Markdown pages stay unchanged.",
      },
      {
        title: "Add to Queue",
        zh: "运行中的 CLI / SDK / CaseIQ Run 显示 Add to Queue：多条消息与附件持久排队，按同一会话 FIFO 执行，前一个 Run 失败、取消或超时后仍继续。刷新与重启保留队列；排队不改写当前 Prompt，未开始的消息可在 Run 详情取消。SDK 另保留 Steer now 即时发送；同请求重试不重复创建 Run。",
        en: "Active CLI/SDK/CaseIQ Runs show Add to Queue: messages and attachments persist and execute FIFO in the same session, continuing after failure, cancellation or timeout. Refresh/restart retains the queue. Queueing does not rewrite the active Prompt; cancel waiting messages from Run details. SDK retains separate immediate Steer now; same-request retries do not create duplicate Runs.",
      },
      {
        title: "Quick Work Renaming",
        zh: "点击 Current 或 Archived 卡片标题旁的铅笔直接重命名：Enter 或勾号保存，Esc 或取消按钮放弃。名称自动去除首尾空白，限 1-200 字符；不重命名磁盘目录或改写 Prompt、Run 历史，失败保留草稿并显示错误。",
        en: "Click the pencil beside a Current or Archived card title to rename inline: Enter/checkmark saves, Esc/cancel discards. Names are trimmed to 1-200 characters; the folder, Prompt and Run history stay unchanged, and failures retain the draft with a visible error.",
      },
      {
        title: "Composer Keyboard Shortcuts",
        zh: "输入框按 Enter 执行主按钮：运行中加入队列，结束后发送 Follow Up；Shift+Enter 换行，按钮旁显示小字提示。SDK 的 Steer now 使用独立按钮。输入法确认候选词与长按回车不重复提交；按钮禁用时快捷键同样不能提交。",
        en: "Enter to queue while running, Enter to send after completion, and Shift+Enter for a new line. SDK Steer now has a separate button, with a small hint beside the actions. IME confirmation does not submit, held Enter does not repeat-submit, and keyboard submission respects the disabled action.",
      },
      {
        title: "Scroll-to-load Earlier History",
        zh: "对话滚到顶部后继续向上滚动，自动连续读取更早分页，直到出现新的可见用户/助手正文（含仅附件消息）或到达历史起点；只有工具、子代理或空记录的分页不提前停止，也不丢弃记录。保持阅读位置，加载中避免重复请求，失败保留已读页，Retry 从最后进度继续。Pin 历史窗口同样适用；切换视图或跳转 Pin/最新消息会取消当前批次。",
        en: "Keep scrolling upward at the top to read earlier pages until a newly visible user/assistant message (including attachment-only input) appears or history ends. Tool-only, subagent-only and empty pages do not stop the batch or lose records. Reading position is preserved, overlapping requests are blocked, and failures retain completed pages for Retry. Pinned-history windows behave the same; changing views or jumping to a Pin/latest cancels the batch.",
      },
      {
        title: "Missing Directory Auto-archive",
        zh: "本机 Work 根目录确认不存在时自动归档，保留数据库中的历史，不重建目录。启动、列表加载及后台每 30 秒检查；活跃 Run、Terminal 占用、访问错误和非本机 Work 不会被误归档。",
        en: "Confirmed missing local Work roots are automatically archived without recreating folders or deleting database history. Checks run at startup, on listing and every 30 seconds; active Runs, Terminal ownership, access errors and foreign-host Works are protected.",
      },
      {
        title: "Quick Start & Initial Setup",
        zh: "新增中英对照快速入门：Windows/macOS/Linux 后台启动命令，以及 Prompt 模板、常用根目录、Execution defaults 和首个任务的推荐流程。",
        en: "Adds a bilingual Quick Start with Windows/macOS/Linux background startup commands, recommended Prompt templates, saved root directories, execution defaults, and the first-Work workflow.",
      },
      {
        title: "Refresh-Stable Input Order",
        zh: "刷新分页未包含当前 Follow Up 的原始输入时，按保存的提交时间在后续回复之前显示，不追加到时间线底部；向上滚动加载更早历史后以原始消息替换并去重。",
        en: "When a refreshed history page omits the current Follow Up input, its saved prompt appears before later replies by submission time instead of at the bottom. Earlier history replaces the placeholder without duplication.",
      },
      {
        title: "Run Concurrency",
        zh: "默认 RUN_CONCURRENCY 调整为 5；单个服务进程最多同时执行五个队列 Run。环境配置修改后需重启，不改变同 key 串行或独占等待规则。",
        en: "RUN_CONCURRENCY now defaults to 5 queued Runs per server process. Restart after changing the environment setting; same-key serialization and exclusive waiting rules remain unchanged.",
      },
      {
        title: "Selected Directory References",
        zh: "New work 名称栏显示单击选中文件夹内部的直接内容，不显示兄弟目录。支持光标插入、选区替换和独立刷新；只引用名称，不递归或上传。",
        en: "The New work strip shows the selected Work Directory's immediate contents, not its siblings. Insert names at the caret or replace selected text, with independent refresh and no recursion or upload.",
      },
      {
        title: "Message Attachments",
        zh: "Follow Up / Steer now 支持粘贴、拖放、选文件及仅附件发送：单文件 25 MiB、每条最多 10 个、合计 100 MiB。点击发送才保存到所属 Work，失败保留草稿和上传引用。",
        en: "Follow Up / Steer now support paste, drop, selection and attachment-only messages: 25 MiB per file, 10 files and 100 MiB per message. Send saves files in the owning Work; failures retain drafts and upload receipts.",
      },
      {
        title: "Conversation Workspace",
        zh: "Work 详情使用可用宽度，独立侧边选项卡、固定工具栏和底部 Follow Up 输入框为对话留出空间；文件区支持展开目录和安全新标签页访问。",
        en: "Available-width Work details use side tabs, a pinned toolbar and a bottom-docked Follow Up composer. Expand folders in the file pane and open files safely in a new tab.",
      },
      {
        title: "Compact Conversation Activity",
        zh: "正文与间距更紧凑，工具调用按相关 ID 合并并在完成后折叠；空正文和重复展示不再占位，底层历史与审计仍保留。",
        en: "Denser prose and spacing emphasize answers. Related tool calls are grouped and fold on completion; empty prose and duplicate panels are omitted without deleting history or audit records.",
      },
      {
        title: "Default-on Login Autostart",
        zh: "后台 start/restart 就绪后按配置登记当前用户登录自启，显式 stop 移除；默认启用意图不等于已登记。登录仅启动已构建版本，不构建、迁移或崩溃自动重启。",
        en: "Ready background start/restart reconciles current-user login startup; explicit stop removes it. Default-enabled intent is not registration. Login starts a prepared Release without building, migrating or crash restart.",
      },
      {
        title: "Windows PowerShell Compatibility",
        zh: "修复 PowerShell 5.1 将缺失自启值输出为空导致的检查误报；明确区分未登记、有效值与读取失败。只读 status 不会登记自启，服务启动与登记结果分别报告。",
        en: "Fixes Windows PowerShell 5.1 emitting no JSON for an absent startup value. Absence, valid values and read failures remain distinct; read-only status never registers startup, and process/registration results stay separate.",
      },
      {
        title: "Optional Skill Comparison UI",
        zh: "Skill comparison 创建区域默认隐藏，WORKBOARD_SHOW_SKILL_COMPARISON=true 才显示；已有比较结果和后台 API 不受影响。",
        en: "Skill comparison creation is hidden by default; WORKBOARD_SHOW_SKILL_COMPARISON=true reveals it without disabling existing results or APIs.",
      },
      {
        title: "Source Upgrade & Data Retention",
        zh: "本条日期表示当前源码汇总，不是发布或部署确认。CaseIQ 与配对会话新增 WorkSessionPair 表及 Run.providerId 列，Pin 的 WorkConversationPin 表与附件元数据迁移同样需保留；完整 background:restart 会生成 Prisma Client、应用迁移、构建并启动，不重置已有数据。备份包含数据库中的队列与 Pin、Work 附件、私有 CaseIQ 运行状态和原始 Copilot session 历史。",
        en: "This date identifies the source summary, not a release or deployment. CaseIQ and paired sessions add WorkSessionPair and Run.providerId, alongside WorkConversationPin; existing attachment migrations remain required. A full background:restart generates Prisma Client, applies migrations and builds/starts without resetting data. Back up queued Runs and Pins in SQLite together with Work attachments, private CaseIQ runtime state and original Copilot session history.",
      },
      {
        title: "First Run in Terminal",
        zh: "创建 Work 时可直接打开 Windows Terminal，用已保存 Prompt 启动全新的交互式 Copilot Session。",
        en: "Create a Work and immediately open a new interactive Copilot session from its saved Prompt.",
      },
      {
        title: "Background System Notifications",
        zh: "Work、Automation 和聚合 Experiment 在成功、失败或超时时发送主机系统通知，浏览器关闭后仍有效。Windows 使用 Work Board 名称与绿色图标，精简显示状态、名称和指标；点击打开所属 Work，独立 Automation 打开其 Run。",
        en: "Host notifications cover successful, failed and timed-out Work/Automation Runs and aggregate Experiments even with browsers closed. Windows uses the Work Board name/green icon and compact status, name and metrics; selecting opens its Work, or the Run for standalone Automations.",
      },
      {
        title: "Stable Process Info",
        zh: "实时 CPU 与内存轮询不再覆盖冻结的 model、fallback、权限与 timeout 设置，也不会因请求乱序倒退。",
        en: "Live CPU and memory polling no longer overwrites frozen model, fallback, permission, or timeout settings, and responses cannot regress out of order.",
      },
      {
        title: "Terminal Lifecycle Hardening",
        zh: "Terminal 运行历史每分钟保存，启动时补扫。后台每两秒轻量检查终端是否停止，历史稳定后依据退出码或完整回复收口。IN TERMINAL、浅绿色 SYNCING / TERMINAL 区分活动、收口和缺少完成证据，不因关窗口就判成功。",
        en: "Active Terminal history checkpoints once a minute and catches up at startup. A lightweight check detects stops every two seconds and settles stable history based on exit codes or complete replies. IN TERMINAL and light-green SYNCING / TERMINAL distinguish activity, settlement and missing evidence; closing a window is not success.",
      },
      {
        title: "In-App Documentation",
        zh: "新增当前文档页，集中说明功能、入口、运行边界和版本变化。",
        en: "A new in-app documentation page describes features, entry points, operational boundaries, and release changes.",
      },
      {
        title: "New Folder Creation",
        zh: "New Work 的内嵌目录浏览器与 Browse 弹窗可在当前目录创建新文件夹，并自动将其选为 Work Directory。",
        en: "Create a child folder from either New Work directory browser and automatically select it as the Work Directory.",
      },
    ],
  },
  {
    date: "2026-09-03",
    version: "e461da3",
    status: "released",
    title: {
      zh: "可靠会话与运行洞察",
      en: "Resilient sessions and Run insights",
    },
    notes: [
      {
        title: "In-App Follow Up",
        zh: "在 Work 详情页继续向同一 Session 发送 Prompt，并保留父子 Run 导航。",
        en: "Continue an existing Work session from its detail page with parent and child Run navigation.",
      },
      {
        title: "Model & Token Insights",
        zh: "Work 卡片显示实际使用的模型与 input/output token，并提供 cache 与 reasoning 明细。",
        en: "Work cards show actual models and input/output tokens with cache and reasoning details.",
      },
      {
        title: "Completion Integrity",
        zh: "不再只凭 exit code 0 判定成功；未完成工具、子代理或缺少根级最终答复会触发自动续跑。",
        en: "Exit code 0 is no longer enough: unfinished tools, sub-agents, or a missing root response trigger automatic continuation.",
      },
      {
        title: "Markdown Results",
        zh: "Result 支持安全的 GitHub Flavored Markdown 渲染，同时保留原始 artifacts。",
        en: "Results render safe GitHub Flavored Markdown while preserving the original artifacts.",
      },
      {
        title: "Prompt Imports & Local Auth",
        zh: "可读取已有 Prompt 文件，并支持 loopback-only 的免登录本地模式与后台 restart 命令。",
        en: "Existing Prompt files can be imported, with loopback-only login-free local mode and background restart commands.",
      },
      {
        title: "Faster Sync",
        zh: "非 Git 大目录使用增量快照，实时日志只读取有界尾部，显著减少 Sync 与页面卡顿。",
        en: "Incremental non-Git snapshots and bounded live log tails reduce Sync time and UI stalls.",
      },
    ],
  },
  {
    date: "2026-09-01",
    version: "4315291",
    status: "released",
    title: {
      zh: "Work Board 基础版本",
      en: "Work Board foundation",
    },
    notes: [
      {
        title: "CodeBoard to Work Board",
        zh: "将任务执行体验升级为以本地目录和可移植 Prompt 为中心的 Work 工作区。",
        en: "Evolved task execution into a Work workspace centered on local directories and portable prompts.",
      },
      {
        title: "Work Cards & Dual Engines",
        zh: "引入 Work 卡片、可排序布局，以及 Copilot CLI 与 SDK 双引擎。",
        en: "Introduced sortable Work cards and both Copilot CLI and SDK engines.",
      },
      {
        title: "Portable Artifacts",
        zh: "每个 Run 产出 result、transcript、diff、snapshot 和 stdout/stderr 文件。",
        en: "Every Run produces result, transcript, diff, snapshot, and stdout/stderr artifacts.",
      },
      {
        title: "Terminal Resume & Skill Comparisons",
        zh: "支持 Windows Terminal 恢复 Session，以及基于冻结副本的 Skill variants 对比。",
        en: "Added Windows Terminal session resume and Skill variant comparisons from frozen copies.",
      },
      {
        title: "Automation Compatibility",
        zh: "保留手动、cron、GitHub webhook 和 Bearer API 自动化入口。",
        en: "Preserved manual, cron, GitHub webhook, and bearer API automation triggers.",
      },
    ],
  },
];

export const docsSections: DocsSection[] = [
  {
    id: "quick-start",
    title: "Quick Start",
    subtitle: {
      zh: "首次使用建议：启动网站后，先配置模板、常用目录和执行默认值，再创建第一个 Work。",
      en: "Start the website, configure reusable templates, a preferred working directory and execution defaults, then create your first Work.",
    },
    features: [
      {
        title: "Prerequisites",
        zh: "安装 Git、Node.js（推荐 24 LTS，包含 npm）和 GitHub Copilot CLI，确保终端可运行 copilot，并用有 Copilot 权限的账号执行 copilot login。本地网站的两个 Entra 凭据保持为空即可免登录、仅 loopback 访问；Copilot 登录和 MCP 服务授权是独立的。",
        en: "Install Git, Node.js (24 LTS with npm recommended), and GitHub Copilot CLI on PATH. Run copilot login with an account that has Copilot access. Leave both website Entra credentials empty for login-free loopback access; Copilot sign-in and MCP authorization are separate.",
      },
      {
        title: "Windows PowerShell",
        zh: "在终端依次执行；已有 checkout 时跳过 clone 并进入项目目录。复制不会覆盖已有 .env。首次 background:start 自动生成 Prisma Client、应用数据库迁移并构建应用，等待成功提示后访问本机 3100 端口。",
        en: "Run these commands in order; skip clone and enter the project folder if a checkout already exists. The copy preserves an existing .env. First background startup generates Prisma Client, applies migrations and builds the app. Wait for success, then open the local site on port 3100.",
        code: [
          "git clone https://github.com/chunxli/WorkBoard.git",
          "Set-Location .\\WorkBoard",
          "if (-not (Test-Path .env)) { Copy-Item .env.example .env }",
          "npm ci",
          "npm run background:start",
          'Start-Process "http://127.0.0.1:3100"',
        ].join("\n"),
      },
      {
        title: "macOS / Linux",
        zh: "首次启动完成后打开 http://127.0.0.1:3100。默认登记当前用户登录自启动；不需要时在启动前将 .env 中 WORKBOARD_AUTOSTART 改为 false。Linux 自启动要求可用的 systemd 用户服务，否则先关闭该选项。",
        en: "After startup succeeds, open http://127.0.0.1:3100. Current-user login autostart is enabled by default; set WORKBOARD_AUTOSTART=false in .env before starting to opt out. Linux autostart requires working systemd user services; disable it first if unavailable.",
        code: [
          "git clone https://github.com/chunxli/WorkBoard.git",
          "cd WorkBoard",
          "test -f .env || cp .env.example .env",
          "npm ci",
          "npm run background:start",
        ].join("\n"),
      },
      {
        title: "Prompt Templates",
        zh: "进入 Settings → Prompt templates，填写名称与 Prompt 后点击 Add template；或用 Import file 导入 Markdown/文本后保存。建议先准备问题分析、报告生成等 1–2 个模板，明确目标、输入、输出与限制。在 New work 的 Quick templates 选择模板，或在 Follow Up 输入框下方的 Saved prompts 面板中点击模板填入草稿、点右侧 Send / Queue 一键直接发送（已有草稿时可切换 Append 追加或 Replace 替换），也可在面板内直接新建或把当前草稿保存为新模板；模板不会自动应用到所有任务。",
        en: "In Settings → Prompt templates, enter a name and prompt, then choose Add template; alternatively, Import file loads Markdown/text for saving. Start with one or two templates such as issue analysis or report generation, specifying goals, inputs, outputs and constraints. Use Quick templates in New work, or open Saved prompts beside Add files in Follow Up to insert a saved prompt into the draft, click Send / Queue to dispatch it immediately (switching Append or Replace when the draft has text), or save a new prompt / current draft inline; templates are not automatically applied to every task.",
        href: "/settings#prompt-templates",
        label: "Configure Prompt templates",
      },
      {
        title: "Preferred Working Directory",
        zh: "在 Settings → Work directories 输入标签和绝对路径（如 Projects、C:\\work），点击 Add 保存根目录快捷方式。路径属于运行 Work Board 的电脑。回到 Work → New work，在左侧选择已保存根目录；同一浏览器、同一用户会记住上次选择，刷新或服务重启后恢复。每个 Work 的实际 Work Directory 仍需单独选择。",
        en: "In Settings → Work directories, enter a label and absolute path, such as Projects and C:\\work, then choose Add to save a root shortcut on the machine hosting Work Board. Select that saved root on the left of Work → New work. The same browser/user remembers it across refresh and server restarts; select each Work's actual Work Directory separately.",
        href: "/settings",
        label: "Configure Work directories",
      },
      {
        title: "Recommended Execution Defaults",
        zh: "在 Settings → Execution defaults，建议从 Runtime: Copilot CLI、Model: Auto、Permissions: Standard tools 开始，Context 与 Think effort 保持 Default。按任务时长设置 Timeout；Automation 有独立超时。点击 Save defaults，仅影响之后新建的 Work/Automation，不覆盖现有配置。Full access 仅在明确需要且信任目录时选择。",
        en: "In Settings → Execution defaults, start with Runtime: Copilot CLI, Model: Auto and Permissions: Standard tools; leave Context and Think effort at Default. Set task-appropriate timeouts; Automation has its own timeout. Save defaults applies to newly created Works/Automations, not existing items. Select Full access only when explicitly needed and the folder is trusted.",
        href: "/settings#execution-defaults",
        label: "Configure Execution defaults",
      },
      {
        title: "Your First Work",
        zh: "在 Work → New work 选择目录，填写目标和期望输出，可添加图片或文件，然后 Create & Run。Create only 只保存，稍后可用 Execute。Conversation 查看回复和工具，文件区查看产出；Raw output 与 Run history 提供细节。CLI 结束后用 Send Follow Up 沿用会话继续，运行中可用 Add to Queue 排队下一条消息。任务会操作真实文件，重要内容先备份或使用 Git。",
        en: "In Work → New work, choose a folder, describe the goal and expected output, optionally add images/files, then Create & Run. Create only saves for a later Execute. Review Conversation, the file pane, Raw output and Run history. After a CLI Run finishes, Send Follow Up continues the same session; while running, Add to Queue queues the next message. Runs operate on real files: back up important content or use Git first.",
        href: "/work",
        label: "Create your first Work",
      },
    ],
  },
  {
    id: "work-lifecycle",
    title: "Work Lifecycle",
    subtitle: {
      zh: "从本地目录创建、执行、追问、审阅到归档的完整流程。",
      en: "The full lifecycle from local directory creation through execution, follow-up, review, and archive.",
    },
    features: [
      {
        title: "New Work",
        zh: "输入或浏览绝对路径，使用当前目录、复制已注册 Resource，或创建递增编号的目录副本。缺失目录会自动创建。",
        en: "Enter or browse an absolute path, use it directly, copy a registered Resource, or create the next numbered folder copy. Missing directories are created automatically.",
        href: "/work",
        label: "Open Work Board",
      },
      {
        title: "Prompt File Names",
        zh: "New work 的 Prompt 下方提供单行横向滚动栏，显示已选 Work Directory 内的全部直接子项（含点号开头名称），不递归。单击左侧文件夹即可显示它内部的内容，无需双击进入；Directory 输入、Browse、Use current、新建及复制后的路径均同步，单纯浏览其他父目录不会改变来源。点击或键盘激活名称后替换选中文字，或在上次光标处插入，按需补空格并恢复焦点。仅引用名称，不改变路径、不读取或上传内容。名称栏有独立刷新/重试；未选、缺失或无权读取时明确提示，不用上级目录兜底，保留原有模板、Read Prompt 与创建流程。",
        en: "A single-row horizontal strip below the New work Prompt lists all immediate entries inside the selected Work Directory, including dot-prefixed names, without recursion. Single-click a left-side folder to show its contents without double-clicking into it. Directory input, Browse, Use current, new folders and copied destinations all update that source; merely browsing another parent does not. Activate a name to replace selected text or insert at the remembered caret, adding spaces only as needed and restoring focus. Names do not change paths or read/upload contents. The strip has independent refresh/retry; unselected, missing or unreadable paths show explicit feedback, never parent-folder fallback. Templates, Read Prompt and Create actions remain unchanged.",
      },
      {
        title: "Create Actions",
        zh: "Create only 只保存；Create & Open Terminal 用保存后的 Prompt 启动第一个交互式 Terminal Session；在 New work 的多会话启动模式中可配置 1–5 个并发 Session（自由组合 Copilot CLI 与 CaseIQ 并独立配置模型/Advanced 参数，兼容原有 Create & Run Both 双会话快捷流程）；最右侧主按钮 Create & Run 在应用内启动所选 Runtime 或已配置的多会话组。",
        en: "Create only saves; Create & Open Terminal starts the first interactive Terminal session; New work supports configuring 1–5 concurrent Session slots (mixing Copilot CLI and CaseIQ with per-session model/Advanced settings, retaining Create & Run Both (CLI + CaseIQ) paired launch on the local Windows host); Create & Run on the far right starts the selected Runtime or multi-session group in-app.",
        href: "/work",
        label: "Create Work",
      },
      {
        title: "Work Cards",
        zh: "卡片显示状态、目录、引擎、实际模型、token、Automation 数量与 Terminal 状态；可直接在 Windows Explorer 或 VS Code 打开 Work，Current Work 支持拖动排序。",
        en: "Cards show status, directory, engine, actual models, tokens, Automation count, and Terminal state; Work directories can open directly in Windows Explorer or VS Code, and Current Work supports persistent drag ordering.",
        href: "/work",
        label: "View cards",
      },
      {
        title: "Quick Work Renaming",
        zh: "点击 Current 或 Archived 卡片标题旁的铅笔编辑名称，Enter 或勾号保存，Esc 或取消按钮放弃；输入法确认候选词不会保存。名称自动去除首尾空白，限 1-200 字符，仅更新 Work 显示名与元数据，不改变目录、Prompt、Run 历史或归档状态。编辑时禁用该卡片的拖动和归档，保存中阻止重复提交；失败保留草稿并显示错误。长名称在窄屏内换行，不撑宽卡片。",
        en: "Click the pencil beside a Current or Archived card title to edit inline: Enter/checkmark saves, Esc/cancel discards. IME confirmation does not save. Names are trimmed to 1-200 characters; only the Work label and metadata change, not the folder, Prompt, Run history or archived status. Editing blocks card drag/archive actions; saving blocks duplicate submissions. Failures retain the draft with a visible error, and long names wrap within narrow cards.",
        href: "/work",
        label: "Rename a Work",
      },
      {
        title: "Execution Settings",
        zh: "执行设置、Settings 和 Execute 提供 Copilot CLI / Copilot SDK / CaseIQ 选择。内置默认 CLI，但尊重用户保存的默认值。CLI 直接执行本机 copilot -p；CaseIQ 通过原始启动器准备后运行原生 Prompt，回答仍在网页；两者都不借用 SDK。SDK 保留当前会话能力及 MCP blocker。Execute 覆盖仅作用于当次 Run，每个 Run 冻结真实引擎、Provider 和设置，不改写历史。Follow Up 继承父 Run 的引擎和 session，而不是下一次 Execute 的选择。",
        en: "Execution settings, Settings and Execute offer Copilot CLI / Copilot SDK / CaseIQ. CLI remains the built-in default and saved defaults are respected. CLI directly runs copilot -p; CaseIQ prepares through its original launcher and returns its native Prompt output to the web. Neither borrows SDK session control. Execute overrides affect that Run only; each Run freezes its engine, provider and settings. Follow Up inherits its parent's engine and session rather than the next Execute selection.",
      },
      {
        title: "Paired Work Sessions",
        zh: "本机 Windows 支持在同一 Work 中配置 1–5 个并发 Session（自由组合多个 Copilot CLI 与 CaseIQ，每个 Session 可独立配置模型、Context、Think effort、Agent 与 CaseIQ 参数），并保留原有的 Create & Run Both（或未运行且无 Automation 的 Work 在 Prompt → Run Both Sessions）双会话入口。并排视图支持为每个 Session 分栏独立拖动调节宽度并记住布局（提供 Reset widths 一键复位，旧双栏也支持拖动比例与双击/按 Enter 恢复等宽），窄屏上下排列并提供 Jump to。使用 Send to both Sessions / Send to all Sessions 同步发送同一条 Follow Up 与附件（任一侧不可接收时明确提示，不单边偷偷发送），提交后显示各侧 Accepted 或 Added to queue 回执链接；切到单个 Session 标签仅向该 Session 发送。各分栏标题栏均提供独立的 Terminal Resume 按钮（Copilot CLI 分栏使用原生 `copilot --resume`，CaseIQ 分栏使用 CaseIQ 原生启动器恢复对应 Session）与独立的 Raw output 视图切换。原 Work 目录保留共享输入，各 Session 分别在 `work-results-<CLI-session-id>\\copilot-cli`、`caseiq` 或各自槽位子目录执行（指令边界，非系统文件沙箱），标题栏文件夹图标及 Work files 的 Shared / Copilot CLI / CaseIQ 可直接打开对应目录。",
        en: "On the local Windows host, a single Work can launch 1–5 concurrent Sessions (mixing Copilot CLI and CaseIQ with independent per-session Model, Context, Think effort, Agent, and CaseIQ settings) alongside Create & Run Both (or Prompt → Run Both Sessions on an unrun Work without Automations). Side-by-side lanes support independent draggable column widths remembered per browser (with Reset widths; legacy pairs also remember split ratio and double-click/Enter resets equal width; narrow screens stack with Jump to). Send to both Sessions dispatches one Follow Up and attachment set across lanes—blocking cleanly if any side is unavailable—and shows Accepted or Added to queue Run links; choosing a single lane targets only that Session. Each lane's toolbar also provides an independent Terminal Resume action (`copilot --resume` for Copilot CLI, and the native CaseIQ launcher for CaseIQ) alongside a separate Raw output toggle. The shared Work directory holds input while lanes execute in `work-results-<CLI-session-id>\\copilot-cli`, `caseiq`, or per-slot subfolders (instructional isolation, not an OS sandbox), with header folder icons and Shared / Copilot CLI / CaseIQ views in Work files.",
      },
      {
        title: "Compact Work Details",
        zh: "Work 详情和该页导航使用可用屏幕宽度，手机保留 16px、较大屏幕保留 24px 边距；其他页面仍居中。桌面分隔线两侧留有空隙，让会话正文和 Follow Up 输入框不紧贴侧栏。横向拖动 Conversation 两边的分隔线可分别调整左右栏宽度，当前浏览器会记住宽度；双击分隔线恢复该侧默认宽度，聚焦分隔线后也可用左右方向键调整。顶部工具栏另提供左右侧栏折叠按钮（PanelLeft / PanelRight）一键收起左侧边栏或右侧 Work files 为对话腾出完整宽度，并记住折叠偏好（点击打开结果文件时自动展开右侧栏）。圆角工具栏随亮/暗主题着色并吸附在全局导航下，会话视图与当前 Run 分组显示，Follow Up 保持突出，复制路径、Explorer、VS Code、Terminal 恢复和归档直接以紧凑图标展开在栏上。点击名称旁的 Work details 可查看完整名称和元数据，不会推移对话。桌面工具栏控件高 32px，触控目标至少 44px，窄屏自动换行。默认显示 Conversation；执行设置、Prompt、Run history 在独立侧边选项卡中，窄屏改为横向选项卡。CaseIQ 的 SupportIQ 登录与 MCP 工具审批横幅默认不显示，仅在实际需要操作时按需出现。Follow Up 返回对话并聚焦草稿，输入框停靠面板底部，消息独立滚动。队列有等待消息时，工具栏保留当前 Run，不跳到队列尾部。历史数量仅表示已加载的 Run（包括等待中的消息），不是终身总数。右侧文件区可展开目录、在新标签页打开文件或插入路径，底部提供当前 Session 的 Pins；窄屏在 Files 选项卡访问。",
        en: "Work details and its navigation use the available screen width with 16px mobile / 24px larger-screen gutters; other pages stay centered. Desktop dividers have space on both sides so messages and the Follow Up composer do not crowd the side panes. Drag the dividers beside Conversation to resize each visible side pane. The browser remembers the widths; double-click a divider to reset its side, or focus it and use the Left/Right arrow keys. Top toolbar collapse buttons (PanelLeft / PanelRight) hide either side panel to give Conversation full width and persist across reloads (auto-expanding Work files when opening result files). A theme-tinted rounded toolbar stays below global navigation and groups session views and current Run controls, keeping Follow Up prominent with direct icon buttons for Copy path, Explorer, VS Code, Terminal Resume, and archiving right on the bar. Open Work details beside the title to read the full name and metadata without shifting the conversation. Controls are 32px on desktop, with at least 44px touch targets and wrapping on narrow screens. Conversation is the default; execution settings, Prompt and Run history use separate side tabs, horizontal on narrow screens. CaseIQ SupportIQ sign-in and MCP tool approval banners remain hidden while idle/verified and surface only when action is needed. Follow Up focuses the draft; the composer stays docked while messages scroll independently. Waiting messages do not move the toolbar from the current Run to the queue tail. History counts loaded Runs, including waiting messages, not the lifetime total. The right pane expands folders, opens files or inserts paths, with this Session's Pins below; narrow screens use the Files tab.",
      },
      {
        title: "Folder List and Work Name",
        zh: "New work 左侧目录列表随可用列高扩展，列表内部滚动，不会为了显示所有文件夹而无限拉高表单。手机布局保留合理的列表基础高度。Advanced settings 中的 Name 原本只是 Work 显示名，不会重命名磁盘文件夹；该重复输入已移除，新 Work 名称直接由所选目录推导。现有 Work 名称、目录、Prompt 与历史不变。",
        en: "The New work folder list grows with the available directory-column height and scrolls internally instead of stretching the form to fit every folder. Mobile retains a bounded base list height. Advanced Name was only a Work display label, not a disk-folder rename operation; that redundant input is removed and new Work names derive from the selected directory. Existing names, directories, prompts and history are unchanged.",
      },
      {
        title: "Model Availability",
        zh: "主模型与 Fallback 列表使用本机 CLI 支持名单及当前 Copilot 账户的模型目录和 policy，并同步解析每个模型支持的 Think effort 档位与 `long_context` 能力。账户未提供、禁用或尚未启用的模型显示 Unavailable，灰色且不可选择；表单自动禁用当前模型不支持的 Think effort 或 `long_context` 选项，运行时遇到上游拒绝时也会自动逐级降档 effort 或回退默认上下文重试。已保存的值仍保留并提示，不自动清空或改成 Auto。读取失败时明确标为 Unverified，保留候选项并可 Retry。目录信息短时缓存，Refresh models 可重新验证。仅查询元数据，不创建推理 Session、不发送收费测试 Prompt；不保证实时配额、网络或参数组合始终可用。Work 与 Automation 的模型选择行为保持一致。",
        en: "Primary and fallback choices combine native CLI support IDs with the current Copilot account catalog and policy, also reading per-model supported Think effort tiers and `long_context` capability. Unlisted, disabled or not-enabled models remain visible as disabled Unavailable options, and unsupported effort/context options are disabled in forms with automatic runtime step-down/fallback if rejected upstream. Saved values are retained with a warning, not cleared or silently changed to Auto. Failed verification explicitly marks choices Unverified with Retry. Metadata is cached briefly; Refresh models rechecks it. No inference session or paid test Prompt is created. Live quota, network and context/reasoning-parameter compatibility are not guaranteed. Work and Automation selectors use the same behavior.",
      },
      {
        title: "Session Conversation",
        zh: "同一 session 的用户与助手消息跨 Run 展示，正文采用 13px 字体与紧凑间距，空正文不生成空白消息卡片。连续已结束的工具调用和相邻的运行元数据（含中途失败调用）合成一条默认折叠的摘要并在摘要标出失败数，展开可逐个查看参数、结果和技术事件。消息、新用户轮次和 Session 重新开始会断开合并；执行中的当前轮次保持独立展开以展示实时进度。不再重复展示 session Run 列表或 Steering audit 区域，但保留底层历史、审计和当前指令的交付/重试提示。刷新按分页恢复最近历史；滚到顶部继续向上滚动会连续拉取，直到出现新的可见用户/助手正文或仅附件消息，或历史已全部读完，不因纯工具、子代理或空分页提前停止。工具记录仍保留，阅读位置不变，失败保留进度并可 Retry；Pin 历史窗口同样适用。顶部小字也可点击或用键盘操作。若当前 Follow Up 的原始输入位于更早分页，已保存的输入按提交时间显示在后续回复之前，加载原始消息后自动去重，不再追加到时间线底部。保留分页、原始日志和完整 session 下载，不拼接不同 session 或伪造缺失数据。",
        en: "User and assistant turns span linked Runs in the same session, with 13px prose and tighter spacing. Empty prose does not create blank bubbles. Consecutive finished tool calls and adjacent runtime metadata—including turns with failed calls—fold into one summary with failed counts highlighted; expand it to inspect each call's arguments, results, and technical events. Messages, new user turns, and session starts or resumes separate groups, while live Running progress remains visible separately. Duplicate session-Run and Steering-audit panels are removed, not their stored history, audit data or inline delivery/retry feedback. Refresh restores recent history in pages. Keep scrolling upward at the top to fetch until a new visible user/assistant message or attachment-only input appears, or history ends; tool-only, subagent-only and empty pages do not stop the batch. All records and reading position are preserved, with retained progress and Retry on failure, including in pinned-history windows. The top hint remains clickable and keyboard-accessible. If the current Follow Up input is in an earlier page, its saved prompt is placed by submission time before later replies and deduplicated when the source message loads, never appended to the timeline bottom. Pagination, raw output and full session download remain available; different sessions and missing data are never merged or invented.",
      },
      {
        title: "Session MCP & Skill Usage",
        zh: "Conversation 左下角的 Session usage（窄屏位于 Follow Up 上方）按名称列出当前选中 Session 已记录的 MCP 服务调用与 Skill 调用。统计覆盖该 Session 跨 Run 与 Follow Up 保留的全部历史，包括尚未加载到屏幕的消息；主数字统计已记录的调用启动次数，匹配到失败结果的 MCP 调用在红色括号中单独标出，缺失结果不计为失败，Skill 仅记录调用次数，配置、权限提示与正文提及不计入。",
        en: "Session usage in the lower-left of Conversation (or expandable above Follow Up on narrow screens) lists recorded MCP server calls and Skill invocations by name across the selected Session's retained Runs and Follow Ups, including unloaded history pages. Counts reflect recorded call starts once, with matched MCP failures shown in red parentheses; missing results are not counted as failures, Skills report invocations only, and configurations, permission prompts or text mentions do not count.",
      },
      {
        title: "Conversation Code Copy",
        zh: "每条 AI 回复尾部右侧提供轻巧的完整回复复制按钮组：点击默认 Copy 直接复制为 HTML（同时写入 `text/html` 富文本与 HTML 源码，可直接粘贴到 Outlook / Teams / Word / OneNote，也可粘贴到代码编辑器），旁侧提供 MD（原始 Markdown）与 Text（纯文本，自动去除 Markdown 标记与 Copy/Pin 控件）。对话中的 fenced / 缩进代码块及展开的工具代码输出另提供独立无边框 Copy 图标，桌面尺寸 28px，触屏点击区域 44px，保留缩进、换行与特殊字符；成功显示绿色勾号与提示，剪贴板失败明确报错。内联代码和其他页面的 Markdown 渲染保持原样。",
        en: "Each assistant reply includes a compact footer bar on the bottom right: clicking Copy copies the full reply as HTML (writing both `text/html` rich text for Outlook/Teams/Word/OneNote and clean HTML markup), alongside MD (raw Markdown) and Text (plain text stripped of Markdown syntax). Fenced/indented conversation blocks and expanded tool code use a borderless Copy icon, 28px on desktop with a 44px touch target, preserving indentation, line breaks and special characters while excluding Markdown fences, language labels and Copy/Pin controls. A green check/tooltip confirms success; clipboard errors and retry stay explicit. Inline code and other Markdown surfaces remain unchanged.",
      },
      {
        title: "Precise Conversation Pins",
        zh: "助手输出的段落、标题、列表或代码行右侧可 Pin，右下方按当前 Session 展示预览，数据库持久化，刷新和换浏览器保留。点击后定位并高亮精确源行；未加载的旧消息直接打开有限历史片段，可向前/后加载或返回最新消息，草稿和当前 Run 不变。可在原位置或列表取消 Pin；源历史替换、修改或缺失时明确提示而不跳到其他内容。Follow Up 复用 Session，重新 Run 新建 Session，Pin 不跨 Session 混合。",
        en: "Pin assistant paragraphs, headings, lists or exact code lines from their right edge. The lower-right shelf previews only this Session's database-persisted Pins across refreshes/browsers. Click to focus/highlight the source line; unloaded older messages open a bounded history window with earlier/later navigation or Back to latest, preserving drafts/current Runs. Unpin at the source or shelf; changed/replaced/missing history stays explicit. Follow Up reuses its Session; new Work Runs create new Sessions, so Pins never mix sessions.",
      },
      {
        title: "Work File References",
        zh: "Work files 中普通文件和目录的右侧按钮插入服务器原生绝对路径，保留 Unicode、空格和文件名；配对 Work 可通过标题栏文件夹图标或 Shared / Copilot CLI / CaseIQ 直接切换查看共享目录与各侧输出目录，不改变发送目标。Run 结束时自动刷新列表，将本次新生成的文件（以及包含未读新文件的折叠目录和配对分栏）高亮标记为 New；点击打开或引用该文件后高亮自动平滑褪去。Follow Up 记住光标或选区，未定位时追加，插入后保持光标可继续输入；窄屏从 Files 选项卡自动返回 Conversation。不上传、不自动发送，也不暴露符号链接或特殊文件路径。冻结、发送或输入法组合输入期间禁用；超出消息长度限制保留原草稿并提示。",
        en: "The action beside ordinary Work files/folders inserts the server-native absolute path, preserving Unicode, spaces and names; paired Works also switch directly via lane folder icons or Shared / Copilot CLI / CaseIQ without changing Follow Up targets. Finishing a Run automatically refreshes Work files and highlights newly generated files (plus collapsed parent folders and unselected paired tabs) as New; clicking to open or reference a file smoothly fades its highlight. Follow Up remembers its caret/selection or appends if none; insertion restores focus/caret, including from the narrow Files tab. It neither uploads nor sends or exposes redirected/special-file paths. Locked/sending/composing drafts disable insertion; length errors retain the draft.",
      },
      {
        title: "In-App Follow Up",
        zh: "Add files 旁提供 Saved prompts 悬浮面板，展示用户已保存的 Prompt 模板：点击模板填入输入框并定位光标，点击右侧 Send / Queue 直接发出或入队（已有草稿时支持 Append / Replace），面板内还可一键把当前草稿保存为新模板或新建模板。运行中的托管 CLI / SDK / CaseIQ Run 显示 Add to Queue：Enter 将消息与附件加入持久队列，多条消息按同一会话 FIFO 执行；前一个 Run 成功、失败、取消或超时后都继续。刷新与重启保留队列，输入区展示最早 20 条预览但不限制队列条数，点击可打开 Run 详情查看或取消。排队不改写正在运行的 Prompt，也不将等待消息当作已交付输入显示；执行后的恢复输入按开始时间放在前一条回复之后。结束后主按钮恢复 Send Follow Up。Shift+Enter 换行，输入法与禁用按钮保护保持不变。SDK 另保留 Steer now 即时发送。后续 Run 继承父 Run 的引擎、设置和 session，只发送新内容及新附件；同请求重试不重复创建。外部 Terminal、其他目录或会话占用、跨机器与外部修改冲突仍明确阻止不安全操作。",
        en: "Saved prompts beside Add files opens your user-saved Prompt templates: click a template to insert it into the draft with focus restored, click its Send / Queue action to dispatch immediately (with Append or Replace when the draft has text), or save the current draft / add a new saved prompt inline. Active managed CLI/SDK/CaseIQ Runs show Add to Queue: Enter persists messages/files, and multiple messages execute FIFO in the same session after success, failure, cancellation or timeout. Refresh/restart retains the queue; the composer previews the first 20 waiting entries without limiting queue length, linking to Run details for inspection/cancellation. Queueing neither rewrites the active Prompt nor presents waiting input as delivered; restored executing input uses start time after the predecessor's reply. Completion restores Send Follow Up. Shift+Enter adds a new line. IME confirmation does not send or queue; keyboard submission respects the disabled Send button or Add to Queue action. SDK retains separate immediate Steer now. Follow-ups inherit their parent's engine/settings/session and send only new text/files; same-request retries do not create duplicates. External Terminal, other directory/session owners, foreign hosts and external-edit conflicts still block unsafe operations.",
      },
      {
        title: "Message Attachments",
        zh: "New work 的 Prompt、Follow Up 与 Steer now 均支持粘贴图片、拖放和选择文件，也可只发送附件。单文件最多 25 MiB，每条最多 10 个、合计 100 MiB。选择时仅在页面本地预览；New work 的三种创建入口均先创建 Work、上传文件并保存 Prompt 引用，再运行或打开 Terminal。失败后冻结草稿，重试复用同一 Work 与上传回执，不重复创建；Create only 后可在 Prompt 选项卡查看附件。初始附件使用 .workboard/attachments/<work-id>/<work-id>/，其余消息使用 <message-id>；初始 Prompt 附件复用已有附件元数据，无需额外的附件列迁移。托管 CLI/SDK 收到真实附件，交互 Terminal 仅收到已保存的相对文件路径，不使用不受支持的交互附件参数。Follow Up/Steer 的同请求重试不重复发送已确认或不确定的 Steering。切换选项卡保留草稿，整页刷新或离开页面不会恢复未发送的 File 对象。文件长期保留，包括失败尝试；备份需包含附件目录、数据库与 Session。不自动执行、解压、安装、作为 Skill 导入或随 Work/实验复制。授权链接支持查看与下载；专用下载支持 25 MiB，普通文件预览仍限 16 MiB。剪贴板支持和模型图片/文档能力因环境而异，传输确认不代表模型已理解。",
        en: "New work Prompts, Follow Up and Steer now accept pasted images, dropped or selected files, including attachment-only input: 25 MiB per file, 10 files and 100 MiB total. Selection creates a page-local preview. All three New work actions create the Work, upload files and save Prompt references before running or opening Terminal. Failure freezes the draft; retry reuses the same Work and receipts instead of creating duplicates. Create only exposes saved attachments in the Prompt tab. Initial files use .workboard/attachments/<work-id>/<work-id>/; later messages use <message-id>. Initial Prompt attachments reuse existing attachment metadata without another attachment-column migration. Managed CLI/SDK receive native file attachments; interactive Terminal receives saved relative paths, not unsupported interactive attachment flags. Follow Up/Steer same-request repair never replays accepted or uncertain Steering. Tabs preserve drafts, but full reload/navigation does not restore unsent File objects. Files, including failed attempts, are retained: back up the attachment directory, database and sessions. Files are not executed, unpacked, installed, imported as skills, or included in Work/experiment copies. Owned links allow viewing/download; dedicated downloads support 25 MiB while ordinary preview stays at 16 MiB. Clipboard and model image/document capabilities vary; transport acceptance is not evidence of comprehension.",
      },
      {
        title: "Live Steering",
        zh: "仅活跃 SDK Run 的独立 Steer now 按钮会即时发送到准确的 Run/session，并保留 Prompt、审计和幂等修复。确认不代表模型已应用，不保证停止工具或回滚修改，不确定交付不会自动重发。托管 CLI / SDK 的主按钮 Add to Queue 将消息与附件留给后续 Run，和即时 Steering 不同。CLI 使用原生非交互命令，没有 Steer 或 SDK 控制；后端拒绝 CLI 的新增即时 Steering，但允许安全排队。历史已接受指令仍可修复记录但不会重发。CLI 显示原生命令输出和实际进程指标；SDK 保留其原有指标边界。",
        en: "Only an active SDK Run's separate Steer now button delivers immediately to the exact Run/session, retaining Prompt, audit and idempotent-repair safeguards. Acceptance does not prove application, stop tools or roll back edits; uncertain delivery is not replayed. The primary Add to Queue action on managed CLI/SDK Runs saves messages/files for later Runs instead of immediate Steering. Native CLI is non-interactive without Steer or SDK controls: the backend rejects new immediate CLI Steering while permitting safe queueing. Previously accepted historical records remain repairable without transport replay. CLI shows native command output and process metrics; SDK retains its existing metric limitations.",
      },
      {
        title: "Live Runtime & MCP",
        zh: "此面板仅属于 SDK Run，保留页面内权限审批、Agent 问答、MCP 表单与脱敏连接状态，按钮仍校验用户、主机、Run/session 和策略。SDK 缺少获批 Entra 宿主时保留 Authenticate in Terminal blocker；只有已配置且受支持的认证流程可提供 Sign in。内置 GitHub MCP 沿用 Copilot 账户，已连接服务可 Verify tools。CLI 不显示或调用 SDK 面板，不挂载隐藏的 SDK 会话；原生命令的错误保留在 Conversation 和日志中，不支持的非交互请求明确失败，不自动扩大权限或回退 SDK。两种引擎都不导入其他仓库配置或收集 Token。独立认证失败、MCP 504 及原生 Terminal 专属能力不会因此自动解决。",
        en: "This panel belongs only to SDK Runs, retaining in-page permissions, agent questions, MCP forms and sanitized states. Actions still enforce owner, host, exact Run/session and policy. SDK without approved Entra host configuration retains Authenticate in Terminal; Sign in is offered only for configured, supported flows. Built-in GitHub uses the Copilot account and connected servers retain Verify tools. CLI neither mounts nor invokes the SDK panel or a hidden SDK session. Native errors remain in Conversation/logs; unsupported non-interactive requests fail explicitly without permission escalation or SDK fallback. Neither engine imports foreign repository configuration or collects tokens. Independent authentication failures, MCP 504s and native-Terminal-only capabilities are not automatically solved.",
      },
      {
        title: "CaseIQ Sign-in & MCP Configuration",
        zh: "CaseIQ 网页会话在空闲/已核验状态下于 Conversation 顶部提供默认折叠的 SupportIQ sign-in 与 MCP tool approvals 横幅；当需要登录或正在执行认证流程时，自动隐藏顶部重复的 SupportIQ sign-in 横幅，仅在底部输入框/会话栏上方保留紧凑高亮引导（且在 CaseIQ 启动初始化阶段原生启动器短暂重置软链时保持已核验状态，不产生瞬态闪烁），可启动本地认证窗口、在当前 Run 运行中一键点击 Stop Run & sign in to SupportIQ 立即停止阻塞中的 CaseIQ Run（及待执行队列）并直接拉起认证终端，或输入确切的 `/mcp auth SupportIQ`（作为本地认证动作处理，不发给模型、不创建普通 Run）。在 Windows 主机已登录专用 TSE 账户时，CaseIQ 任务执行与个人配置了受信任 HTTPS SupportIQ MCP 的普通 Copilot CLI 均自动路由至本地 Windows WAM TSE stdio 桥接器（`scripts/supportiq-mcp-bridge.mjs`），使普通 CLI 保持公司租户 MCP 的默认 OneAuth 免登，同时彻底绕开后台客户端对 Windows 凭据管理器共享 OAuth 槽位的覆盖冲突；若在普通 CLI 中通过 Terminal Resume（`[>_]`）打开交互式终端且 TSE 令牌过期或尚未登录，桥接器会自动唤起 Windows WAM 交互式选号/MFA 窗口完成刷新（网页后台 `-p` 模式保持纯静默、不弹窗）。Work Board 同时按原子分片组与 LRU 水位线自动维护 Windows 凭据管理器余量，并在配额告警时保留一键清理入口（绝不读取令牌明文或触碰 GitHub/CLI 主登录与其他凭据）。左侧 MCP configuration 选项卡按当前 Work 内的具体 CaseIQ Session 管理工具自动批准或手动审批，下一次明确启动的 Run/Follow Up 生效，不热提升当前运行中的任务；旧 `/mcp` 书签校验归属后跳转到对应 Work 面板，无上下文时回到 Work 列表。若存在旧版 Terminal CaseIQ 记录，单独显示 CaseIQ Terminal (legacy) 兼容面板。",
        en: "CaseIQ web conversations show collapsed SupportIQ sign-in and MCP tool approvals banners at the top when idle or verified; while sign-in is required or in progress, the duplicate top SupportIQ sign-in banner is hidden so only the compact callout above Follow Up / session details is displayed (preserving verified status across brief native launcher junction resets during CaseIQ initialization without flickering): open the local authentication window, click Stop Run & sign in to SupportIQ while a Run is active to immediately cancel blocking CaseIQ Runs/queued messages and open the sign-in Terminal, or enter exact `/mcp auth SupportIQ` as a local authentication action rather than a model Prompt or Run. On Windows hosts with a signed-in dedicated TSE account in Windows Account Manager, both CaseIQ task runs and personal HTTPS SupportIQ entries in ordinary Copilot CLI automatically route through Work Board's local Windows WAM TSE stdio bridge (`scripts/supportiq-mcp-bridge.mjs`)—preserving default OneAuth for corporate MCPs while bypassing Windows Credential Manager OAuth slot collisions caused by background clients; when opened interactively via Terminal Resume (`[>_]`), the bridge automatically falls back to Windows WAM's interactive TSE sign-in/MFA prompt if silent renewal fails (while headless `-p` web Runs remain strictly non-interactive). Work Board also auto-compacts older Copilot MCP credential groups via LRU watermarks and retains one-click cleanup without reading secret blobs or touching GitHub/CLI sign-in or unrelated entries. The MCP configuration side tab manages automatic or manual MCP approvals per CaseIQ Session in this Work for the next started Run/Follow Up without hot-promoting an active Run; legacy `/mcp` bookmarks redirect to the verified Work panel or `/work`. Works with earlier Terminal CaseIQ Runs retain a separate CaseIQ Terminal (legacy) tab.",
        href: "/docs/caseiq",
        label: "Read CaseIQ guide",
      },
      {
        title: "Run Startup States",
        zh: "PENDING 时，Work 和 Run 详情明确显示等待开始或实际准备步骤，例如准备 Run 文件、恢复 Session、生成目录快照。扫描目录时显示已扫描文件数和已读取数据量，不估算百分比或剩余时间；Copilot 此时尚未启动。状态和扫描进度自动更新，不改变排队、权限或取消逻辑。运行中尚未生成历史仍显示等待记录；已结束 Run 缺少历史时仍可查看日志和产物。",
        en: "While PENDING, Work and Run details distinguish waiting to start from observed preparation steps such as preparing Run files, resuming a session, or creating the workspace snapshot. Directory scans show measured files scanned and bytes read, not a percent or ETA; Copilot has not started. Status and scan progress update automatically without changing queueing, permissions or cancellation. Running sessions without history still show a waiting message, and finished Runs without history retain their logs and artifacts.",
      },
      {
        title: "Live Run Duration",
        zh: "Work 详情、Run 详情、Runs 列表与 Automation 历史中的 RUNNING 时长每秒在页面内更新，不为计时发送网络请求或整页刷新。返回标签页时按实际时间补齐；已结束 Run 保留已记录时长，尚未开始的排队 Run 显示 -。",
        en: "Started RUNNING durations tick every second in Work details, Run details, the Runs list and Automation history, without network requests or page refreshes just to advance time. Returning to the tab catches up to actual elapsed time. Finished Runs retain recorded durations; queued Runs without a start timestamp show -.",
      },
      {
        title: "MCP Microsoft Entra Sign-in",
        zh: "本次分流不是 MCP 认证修复。真实原生 copilot -p 测试中，新 session 的受保护 MCP 调用成功，但同 session --resume 返回 requires authentication；即使命令退出 0，也不能视为该工具成功。此限制如实保留。CLI 使用自己的认证，不读取 WORKBOARD_COPILOT_ENTRA_CLIENT_ID。SDK 缺少获批宿主注册时，needs-auth 服务从首次响应起显示 Authenticate in Terminal，后端也拒绝无效 App 登录；Reload 后保持 blocker，已连接服务保留 Verify tools。在相同目录运行 copilot /mcp 可做 Terminal 诊断，但缓存不保证可复用，不能将 Terminal 成功等同于 App 已认证。SDK 1.0.27+ 可选获批公共客户端注册能力继续保留，不自动注册应用、收集 Token、借用其他应用身份或绕过租户策略。",
        en: "This split is not an MCP authentication fix. Real native copilot -p testing succeeded for a protected MCP in a new session, but same-session --resume returned requires authentication; CLI exit 0 does not prove tool success. That limitation remains explicit. CLI uses its own authentication, not WORKBOARD_COPILOT_ENTRA_CLIENT_ID. SDK without approved host registration shows Authenticate in Terminal from the first needs-auth response and rejects unsupported App login; reload preserves the blocker and connected services retain Verify tools. Local copilot /mcp in the same directory is a Terminal diagnostic, not guaranteed credential sharing or App authentication. Optional approved public-client registration support in SDK 1.0.27+ remains available, without automatic registration, token collection, borrowed identities or tenant-policy bypass.",
      },
      {
        title: "Managed CLI Permissions",
        zh: "原生 CLI 的 Standard tools 使用 --allow-all-tools，仅用户明确选择 Full access 时使用 --allow-all。CLI 不注册 SDK 权限回调，也没有 SDK 审批或问答 UI；非交互模式无法完成的请求明确失败，不偷偷扩大权限。原生命令自行提供的系统登录窗口按 CLI 正常流程工作。SDK 保留现有审批、问答及组织策略处理。更换引擎不会修改已启动 Run 的权限快照，也不代表 MCP 已认证。",
        en: "Native CLI Standard tools uses --allow-all-tools; only an explicit Full access selection uses --allow-all. CLI has no SDK permission callback or SDK approval/question UI. Unsupported non-interactive requests fail explicitly, without hidden escalation. System sign-in windows provided by the native CLI follow its normal flow. SDK retains its existing approval, question and organization-policy handling. Engine selection does not rewrite a started Run's permissions or prove MCP authentication.",
      },
      {
        title: "User Skill Directories",
        zh: "原生 CLI 按本机版本的默认行为自行发现当前用户与 Work 的 Skills，不通过 SDK 注入配置。SDK 创建、恢复和模型回退继续显式读取 Copilot settings.json 的 skillDirectories，优先使用 COPILOT_HOME，否则使用用户 .copilot；格式错误明确报错。两种方式都不修改权限、自动启用 Skill、导入其他仓库配置或修复独立 MCP 超时。",
        en: "Native CLI discovers user/Work Skills using its installed version's normal behavior, without SDK configuration injection. SDK creation, resume and model fallback still read skillDirectories explicitly from Copilot settings.json under COPILOT_HOME or the user's .copilot home; malformed settings report an error. Neither path changes permissions, automatically enables Skills, imports foreign repository configuration or repairs independent MCP timeouts.",
      },
      {
        title: "Archive & Restore",
        zh: "归档不会删除目录、Prompt、Session 或 Run 历史。启动、打开/刷新 Work 列表及后台每 30 秒检查已确认属于本机、无活跃 Run 的 Work；只有根目录确实不存在且盘符/共享根可访问时才自动移入 Archived，不重建目录或写缺失的 manifest。权限/临时访问错误、子文件缺失、链接目标不可用、Terminal 占用及非本机/主机未知的 Work 均不触发自动归档。目录恢复后可手动 Restore，不自动恢复归档状态。",
        en: "Archiving keeps directories, prompts, sessions and Run history. Startup, Work-list loading/refresh and a 30-second background scan check idle Works known to belong to this host. A missing root is auto-archived only if its drive/share root remains accessible, without recreating folders or writing a missing manifest. Access errors, missing child files, unavailable symlink targets, Terminal ownership and foreign/unknown hosts do not trigger auto-archive. Restore manually after recovering the folder; returning folders are not automatically unarchived.",
      },
    ],
  },
  {
    id: "prompts-files",
    title: "Prompts & Files",
    subtitle: {
      zh: "Prompt 与资源保留在真实目录中，并具备冲突保护和可移植结构。",
      en: "Prompts and resources remain in real directories with conflict protection and a portable structure.",
    },
    features: [
      {
        title: "Portable Prompt Files",
        zh: "Work 管理 `PROMPT.md` 与 `PROMPT-N.md`。New Work 可读取现有 `Prompt`（无扩展名）、`PROMPT.md` 或编号 Prompt，原文件不会被覆盖。",
        en: "Work manages `PROMPT.md` and `PROMPT-N.md`. New Work can read an existing extensionless `Prompt`, `PROMPT.md`, or numbered Prompt without overwriting the source.",
        href: "/work",
        label: "Read Prompt",
      },
      {
        title: "Auto Load on Path Selection",
        zh: "单击目录、Use current、Browse 或新建/复制成功选定 Work 路径时，自动发现并加载该目录的 Prompt；手动输入路径后可点 Read Prompt。仅浏览另一个根目录不切换已选 Work 或读取其 Prompt；多个文件可在选择器中切换。",
        en: "Selecting a Work path through a folder, Use current, Browse, creation or copying discovers and loads its Prompt. After typing a path, use Read Prompt. Browsing another root alone does not change the selected Work or import its Prompt; choose among multiple files from the selector.",
      },
      {
        title: "Autosave & Conflict Detection",
        zh: "Work 详情中的编辑器自动保存，并使用内容 hash 防止覆盖外部修改。",
        en: "The Work detail editor autosaves and uses content hashes to avoid overwriting external edits.",
      },
      {
        title: "Prompt Templates",
        zh: "内置与自定义模板支持 Append/Replace；Settings 可创建、编辑、删除或导入 Markdown、text 与 prompt 文件。",
        en: "Built-in and custom templates support Append/Replace; Settings can create, edit, delete, or import Markdown, text, and prompt files.",
        href: "/settings#prompt-templates",
        label: "Manage templates",
      },
      {
        title: "Common Roots & Explorer",
        zh: "保存常用根目录、浏览直接子目录、在当前目录创建并自动选择新文件夹，以及在 Windows Explorer 打开根目录、子目录或 Work。下拉框按用户在当前浏览器记住上次选择，刷新或重启后恢复；已删除的快捷目录回退到第一项，恢复根目录不会自动选择 Work 路径或读取 Prompt，清除站点存储会重置此偏好。后台更新和窗口焦点刷新不会清空目录列表或中断加载，可用目录刷新按钮重新读取。Work Card 还可直接在 VS Code 打开目录。",
        en: "Save common roots, browse immediate children, create and select a new child folder, and open roots, child folders, or Works in Windows Explorer. The dropdown remembers the last selection per user in this browser across refreshes and restarts; removed shortcuts fall back to the first root. Restoring a root does not select a Work path or read its Prompt, and clearing site storage resets the preference. Background updates and window-focus refreshes preserve the folder list and in-flight loading; use the directory refresh button to reload. Work cards can also open their directory directly in VS Code.",
        href: "/settings",
        label: "Manage paths",
      },
      {
        title: "Portable Directory Layout",
        zh: "`.workboard/` 保存 manifest、Run 输出、variants 与 `attachments/<work-id>/<message-id>/`；配对双会话在共享 Work 目录下使用 `work-results-<CLI-session-id>/copilot-cli` 与 `caseiq` 隔离两侧生成物与产物。附件留在所属 Work，Work/实验复制和托管 Git 快照排除它；不自动删除，备份时应保留。",
        en: "`.workboard/` stores manifests, Run outputs, variants and `attachments/<work-id>/<message-id>/`; paired sessions isolate lane outputs and Run artifacts under `work-results-<CLI-session-id>/copilot-cli` and `caseiq` inside the shared Work folder. Attachments stay in the owning Work and are excluded from Work/experiment copies and managed Git snapshots; retain them in backups because there is no automatic deletion.",
      },
    ],
  },
  {
    id: "runs-sessions",
    title: "Runs & Sessions",
    subtitle: {
      zh: "Run 是不可变的执行记录，包含设置、状态、输出、diff、资源统计和 Session 关系。",
      en: "A Run is an immutable execution record containing settings, status, output, diffs, resource metrics, and session lineage.",
    },
    features: [
      {
        title: "Runs Ledger",
        zh: "Runs 页面按状态筛选并显示 owner、trigger、机器、开始时间、时长、PID 与取消入口。",
        en: "The Runs page filters by status and shows owner, trigger, machine, start time, duration, PID, and cancellation controls.",
        href: "/runs",
        label: "Open Runs",
      },
      {
        title: "Live Output & Process Info",
        zh: "Run 详情优先显示 Result 与 Output，通过 SSE 与轮询同步日志；状态单独读取轻量元数据，首次响应、定时轮询与回到页面都会检查，不依赖对话加载或打开 Raw output。仓库、分支、机器、关联 Run 与 Process Info 收进默认折叠的 Run details；状态、托管 Run 的取消与错误提示保持可见，展开信息不会因当前页面自动刷新而收起。Process Info 保持挂载并显示 PID、CPU、内存及冻结的执行设置。",
        en: "Run pages prioritize Result and Output, with SSE and polling for logs. Separate lightweight metadata checks refresh status on the first response, periodically, and on focus, independently of conversation loading or opening Raw output. Repository, branch, host, related Runs, and Process Info move into Run details, initially closed; status, managed cancellation, and errors stay visible, and same-page automatic refreshes preserve expansion. Process Info stays mounted with PID, CPU, memory, and frozen execution settings.",
      },
      {
        title: "Completion Integrity",
        zh: "CLI exit code 0 不等于完成。仍有 tool/sub-agent、发生取消或缺少根级最终回复时，会恢复同一 Session 最多三次，然后明确失败。",
        en: "CLI exit code 0 does not imply completion. Open tools/sub-agents, cancellations, or a missing root response resume the same session up to three times before an explicit failure.",
      },
      {
        title: "Results & Artifacts",
        zh: "Result 使用安全的 GitHub Flavored Markdown 渲染。每个 Run 可下载 result、transcript、diff、run snapshot、stdout 和 stderr。",
        en: "Results render safe GitHub Flavored Markdown. Every Run exposes result, transcript, diff, Run snapshot, stdout, and stderr downloads.",
      },
      {
        title: "Model & Token Usage",
        zh: "Session 结束后记录实际模型，以及 input、output、cache read/write 和 reasoning tokens；Work 卡片显示摘要。",
        en: "After session shutdown, actual models plus input, output, cache read/write, and reasoning tokens are recorded and summarized on Work cards.",
      },
      {
        title: "Terminal Start, Resume & Sync",
        zh: "首次运行可创建交互 Session；完成 Run 的单栏或配对分栏均可通过 `[>_]` 在 Windows Terminal 恢复同一 Session（Copilot CLI 附带配对 `--add-dir` 与说明并在交互终端支持 SupportIQ WAM 自动弹窗续期；CaseIQ 使用核验过的 PowerShell 7 与原绑定 `finalHome` 启动原生 CaseIQ 恢复且保留 `CASEIQ` 引擎归属）。运行中每分钟保存历史，停止检查与历史保存分开：每两秒检查一次，确认停止且历史至少两秒未变化后收口，无需手工 Sync。",
        en: "Create an interactive session on first run, or use `[>_]` on single Works and paired lanes to resume the exact session in Windows Terminal (Copilot CLI attaches paired `--add-dir` and instructions with interactive WAM TSE renewal fallback; CaseIQ launches native CaseIQ resume via verified PowerShell 7 and its bound `finalHome` while preserving `CASEIQ` engine ownership). Active history checkpoints every minute; a separate two-second stop check settles sessions once stopped history has been unchanged for at least two seconds, without manual Sync.",
      },
      {
        title: "Terminal Activity & Settlement",
        zh: "Work 卡片、Work 详情与 Run 详情统一显示状态：IN TERMINAL 表示仍在运行或启动；浅绿色 SYNCING 表示 Terminal 已停止，历史尚在收口，详情页此时不显示整个 Run 的耗时。缺少完成证据时显示浅绿色 TERMINAL（内部 UNKNOWN），不会因关闭窗口就判成功。Resume 与对话区 Follow Up 可先尝试安全收口，再检查 Session 锁、历史、源状态及冲突；失败会明确提示并保留输入。无法确认活动状态时不开放 Resume。",
        en: "Work cards and both detail pages use consistent status: IN TERMINAL means active or starting; light-green SYNCING means stopped with history settlement pending, without the full Run timer in either detail page. Missing completion evidence shows light-green TERMINAL (internally UNKNOWN), never success just because a window closed. Resume and inline Follow Up may safely settle the parent first, then check session locks, history, source state, and conflicts. Failures stay explicit and retain the draft; unverified activity does not unlock Resume.",
      },
      {
        title: "Recovery & Cancellation",
        zh: "应用重启会恢复 PENDING Run、收口中断 Run，并补同步活动和 UNKNOWN Terminal 历史；运行中的 Terminal 可持续同步，不因超过 24 小时被判为 UNKNOWN。应用内 Cancel 只用于托管 Run；外部 Terminal 必须在 Terminal 中停止，随后自动同步。CaseIQ 网页 Run 在受理取消前持久化停止决定，先请求桥接协作退出并在 5 秒后尝试终止包装进程树，最多等待 22 秒核对包装进程身份与退出回执（收口中返回 202，未确认返回 409 并继续保留 Session 队列占用）；超时走同一路径并结算为 TIMED_OUT。已完成但未写库的 CaseIQ Run 按私有回执在同一数据库事务中补写 Run、实验与 Work 状态且不清空 stdout/stderr 日志；辅助 diff 或 transcript 采集异常记入 `run.json` 的 `artifactWarnings`，缺失结束快照的 Follow Up 在启动前重新采集基线。",
        en: "Restart recovery requeues pending Runs, finalizes interrupted Runs, and catches up active and UNKNOWN Terminal histories. Active sessions keep syncing without a 24-hour callback expiry. In-app Cancel is for managed Runs only; stop external sessions in Terminal and their history synchronizes automatically. CaseIQ web Runs persist stop decisions before acceptance, request cooperative bridge exit before terminating the wrapper tree after 5s, and wait up to 22s to verify wrapper identity and exit receipts (returning 202 while settling or 409 while retaining the Session reservation if unconfirmed); timeouts settle as TIMED_OUT through the same path. Completed CaseIQ Runs interrupted before DB settlement recover atomically across Run, Experiment and Work from verified receipts without clearing stdout/stderr logs; auxiliary diff/transcript issues record `artifactWarnings` in `run.json`, and Follow Up refreshes missing end-state snapshots before starting.",
      },
    ],
  },
  {
    id: "automations",
    title: "Automations",
    subtitle: {
      zh: "面向重复工作和外部触发的可持续任务系统。",
      en: "A persistent task system for repeatable work and external triggers.",
    },
    features: [
      {
        title: "Triggers",
        zh: "支持手动、cron schedule、GitHub webhook 和 Bearer token API 四类触发方式。",
        en: "Supports manual, cron schedule, GitHub webhook, and bearer-token API triggers.",
        href: "/tasks",
        label: "Open Automations",
      },
      {
        title: "Inline Resources",
        zh: "创建 Automation 时可选择、添加、编辑或删除 Resource，无需单独管理工作区。",
        en: "Choose, add, edit, or remove a Resource while creating an Automation, without a separate resource workspace.",
        href: "/tasks/new",
        label: "New Automation",
      },
      {
        title: "Safe Git Execution",
        zh: "可同步默认分支、创建安全分支、冻结 base/final commit，并生成稳定 diff。",
        en: "Synchronize the default branch, optionally create a safe branch, freeze base/final commits, and produce stable diffs.",
      },
      {
        title: "Queue & Timeout",
        zh: "同 Resource 的 Run 串行执行；可选择等待所有更早 Run，并配置独立 timeout。",
        en: "Runs sharing a Resource serialize; optionally wait for all earlier Runs and configure an independent timeout.",
      },
      {
        title: "Webhook & API Security",
        zh: "GitHub webhook 使用 HMAC secret 验证；外部 API 使用只显示一次的 token，并记录最后使用时间。",
        en: "GitHub webhooks verify HMAC secrets; the external API uses one-time-visible tokens and records last use.",
        href: "/settings",
        label: "Manage integrations",
      },
    ],
  },
  {
    id: "experiments-skills",
    title: "Experiments & Skills",
    subtitle: {
      zh: "在同一冻结基线下比较 Skill 对完整任务执行的影响。",
      en: "Compare how Skills affect complete task execution from the same frozen baseline.",
    },
    features: [
      {
        title: "Skill Discovery",
        zh: "Skill comparison 创建区域默认隐藏；在 .env 设置 `WORKBOARD_SHOW_SKILL_COMPARISON=true` 并重启后，可在 Comparisons 选项卡创建比较。发现项目 `.github/skills`，也可添加本地 Skill 目录并校验 hash。开关只影响创建界面及初始扫描，不禁用已有结果或后台 API。",
        en: "The Skill comparison builder is hidden by default. Set `WORKBOARD_SHOW_SKILL_COMPARISON=true` in .env and restart to create comparisons in the Comparisons tab. Discover project `.github/skills` or add a local directory with hash verification. The switch controls only the creation UI and initial scan, not existing results or APIs.",
      },
      {
        title: "Frozen Variants",
        zh: "先复制一次完整 baseline，再为每个 Skill 与可选 no-Skill baseline 创建隔离 variant。",
        en: "Copy one complete baseline, then create an isolated variant per Skill plus an optional no-Skill baseline.",
      },
      {
        title: "Invocation Modes",
        zh: "Explicit 模式在 Prompt 中指定 `/skill-name`；Auto 模式让 Copilot 自主选择。CLI 与 SDK 均可用于实验。",
        en: "Explicit mode names `/skill-name` in the Prompt; Auto mode lets Copilot choose. Experiments support both CLI and SDK.",
      },
      {
        title: "Comparison Results",
        zh: "Work 详情显示 variant 状态、Skill hash、是否调用 Skill、Markdown 结果预览和完整 artifacts 链接。",
        en: "Work details show variant state, Skill hash, whether the Skill was invoked, Markdown result previews, and complete artifact links.",
      },
      {
        title: "Aggregate Notification",
        zh: "所有 variants 收敛后只发送一条系统通知，避免并行实验产生多条干扰。",
        en: "One system notification is emitted after every variant settles, avoiding notification storms from parallel experiments.",
        href: "/settings#notifications",
        label: "Notification settings",
      },
    ],
  },
  {
    id: "settings-auth",
    title: "Settings & Auth",
    subtitle: {
      zh: "集中管理默认执行行为、本地集成和访问边界。",
      en: "Manage default execution behavior, local integrations, and access boundaries in one place.",
    },
    features: [
      {
        title: "App Version & One-Click Updates",
        zh: "顶部导航栏右侧与 Settings → App version & updates 显示当前运行服务的 Git commit 短哈希与分支，并自动检测 `origin/main` 是否有新提交。本机托管后台运行（`npm run background:start`）且工作区干净、处于 `main` 分支、无活跃/排队 Run 时，可一键拉取最新 `origin/main`、按需执行 `npm ci`、运行 Prisma 迁移与重新构建并重启后台服务，就绪后自动刷新页面；远端非本机访问或开发模式下仅展示版本信息并拒绝一键覆盖。",
        en: "The top navigation bar and Settings → App version & updates show the running server's Git commit SHA and branch and check `origin/main` for newer commits. On a clean local `main` checkout running in managed background mode (`npm run background:start`) with no active/queued Runs, click Update to fast-forward `main`, run `npm ci` when lockfiles change, apply Prisma migrations, rebuild, restart the background server, and reload automatically; remote or dev instances remain read-only.",
        href: "/settings#app-updates",
        label: "App version & updates",
      },
      {
        title: "Execution Defaults",
        zh: "设置新 Work 与 Automation 的共享默认值；已存在项目继续使用自己的冻结配置。",
        en: "Set shared defaults for new Work and Automations; existing items retain their saved configuration.",
        href: "/settings#execution-defaults",
        label: "Execution defaults",
      },
      {
        title: "CaseIQ MCP Defaults",
        zh: "本机可在 Settings → CaseIQ installation（或在 New work 选择 CaseIQ 时的内联引导）直接浏览选择并验证保存本机 CaseIQ Git 仓库路径（立即生效，无需重启）。在 Settings → CaseIQ MCP defaults 配置本执行主机新建 CaseIQ Work/session 的初始默认审批策略：默认对已发现 MCP 开启自动批准，也可按已发现服务分别设为继承默认、Automatic 或 Manual approval；同面板还展示本机 Windows 凭据管理器占用与超过 7 天的陈旧 Copilot MCP 凭据一键清理入口。仅新建会话首次初始化时复制当时的默认快照，修改默认值不会改写已有 Work/session 配置；自动批准涵盖所选服务后续或可写工具，但不自动登录、不绕过组织策略、不移除原启动器预批准，也不会重放 Prompt。",
        en: "On the local Windows host, Settings → CaseIQ installation (and the inline quick-setup banner in New work when selecting CaseIQ) lets you browse, verify, and save your local CaseIQ Git repository root with immediate effect and no restart. In Settings → CaseIQ MCP defaults, configure initial approval defaults for new CaseIQ Work/sessions on this execution host: automatic approval starts enabled for discovered MCPs, with per-server Inherit, Automatic or Manual approval choices, plus Windows Credential Manager quota inspection and one-click cleanup for stale (>7d) Copilot MCP entries. New sessions copy the snapshot once at initialization without rewriting existing saved configurations; automatic approval covers future and write-capable tools on selected servers without signing in, bypassing organization policy, removing launcher pre-approvals or replaying Prompts.",
        href: "/settings#mcp-defaults",
        label: "CaseIQ MCP defaults",
      },
      {
        title: "System Notifications",
        zh: "成功、失败、超时通知默认开启，可关闭或发送测试。Windows 首次发送登记当前用户的 Work Board 通知身份，不涉及开机自启；外框和主题由系统控制。点击测试通知打开此设置页；链接使用 AUTH_URL（默认 localhost:3100）。已提交不等于横幅已显示，系统勿扰/通知权限仍有效；原生错误明确提示，macOS/Linux 保留现有能力。",
        en: "Success, failure and timeout notifications default on; disable them or submit a test. Windows prepares a current-user Work Board identity, not login startup; native frames/themes remain OS-controlled. Selecting the test opens Settings; links use AUTH_URL (localhost:3100 by default). Submitted does not mean a banner was shown: OS policy still applies and native errors stay explicit. macOS/Linux retain existing capabilities.",
        href: "/settings#notifications",
        label: "Notification settings",
      },
      {
        title: "Authentication Modes",
        zh: "Entra ID 与 secret 同时配置时要求 Microsoft 登录；两者都为空时，仅在 loopback 启用免登录 Local mode。",
        en: "Configure both Entra ID and secret to require Microsoft sign-in; leave both empty for login-free loopback-only local mode.",
      },
      {
        title: "Templates, Paths & Integrations",
        zh: "管理 Prompt templates、Work root shortcuts、GitHub webhooks 和 API tokens。",
        en: "Manage Prompt templates, Work root shortcuts, GitHub webhooks, and API tokens.",
        href: "/settings",
        label: "Open Settings",
      },
      {
        title: "Global Search & Theme",
        zh: "导航栏可搜索 Work、Resource、Automation 和 Run ID；主题首次跟随系统，之后保存用户选择。",
        en: "Search Work, Resources, Automations, and Run IDs from the nav; theme follows the OS initially and then persists your choice.",
      },
    ],
  },
  {
    id: "operations",
    title: "Operations",
    subtitle: {
      zh: "保持后台进程运行，并理解本地优先架构的安全和可靠性边界。",
      en: "Keep the background process alive and understand the security and reliability boundaries of the local-first architecture.",
    },
    features: [
      {
        title: "Background Commands",
        zh: "使用 `background:start`、`restart`、`status`、`logs` 和 `stop` 管理后台 Release；代码、依赖或 migration 变化后使用完整 restart。start/restart 成功后按配置登记登录自启；显式 stop 即使服务已停止也移除自启项。",
        en: "Use `background:start`, `restart`, `status`, `logs`, and `stop` for the background Release; use a full restart after code, dependencies, or migrations change. Successful start/restart reconciles login startup; explicit stop removes it even when already stopped.",
      },
      {
        title: "Run Concurrency",
        zh: "RUN_CONCURRENCY 默认 5，限制单个服务进程同时执行的队列 Run 数，其余排队；同 key 串行和独占等待可能降低实际并发。只使用正整数，目前没有硬性上限或严格校验；按 CPU、内存、费用和服务限流调整。修改 .env 后重启，不限制单个 Run 内的工具/子代理或手动 Terminal 会话。",
        en: "RUN_CONCURRENCY defaults to 5 queued Runs at once per server process; others wait. Same-key serialization and exclusive waiting can reduce actual concurrency. Use positive integers only: there is no hard cap or strict validation. Adjust to CPU, memory, cost and service limits, then restart after editing .env. It does not cap tools/subagents inside a Run or manual Terminal sessions.",
      },
      {
        title: "Login Autostart",
        zh: "`WORKBOARD_AUTOSTART` 未配置或为空时默认 true，false 允许手动启动但禁用登录自启。支持 Windows 当前用户隐藏启动、macOS LaunchAgent、Linux systemd 用户服务，不提权、不改 linger。登录只启动已构建 Release，不构建、迁移、打开浏览器或提交新指令；无崩溃自动拉起，macOS 退出登录时结束，Linux 已有 linger 可能使用户服务在开机时启动。",
        en: "`WORKBOARD_AUTOSTART` defaults to true when unset/empty; false permits manual startup but disables login startup. Supports hidden Windows current-user startup, macOS LaunchAgents, and Linux systemd user services without elevation or linger changes. Login only starts a prepared Release: no build, migration, browser, new instruction, or crash restart. macOS ends at logout; existing Linux linger can start the user manager at boot.",
      },
      {
        title: "Autostart Status & Recovery",
        zh: "`autostart:status` 只读检查配置意图和实际登记；`sync` 应用开关，`remove` 仅移除登记，不停止运行中的服务，配置错误也可清理。stop/remove 后仅改 true 不会恢复系统项，需显式登记。后台启动成功但登记失败会保留服务。旧脚本的 Cannot inspect Run entry 可能是 Windows PowerShell 5.1 将不存在的值序列化为空输出，更新脚本用明确对象区分缺失、有效值和真正错误，无需重启应用；status 不会自动登记，只有打算修改本机项时才执行 sync。保留 WSH、ACL、冲突等检查；勿删除其他启动项。Linux 仍需可用的 systemd 用户会话。",
        en: "`autostart:status` reads intent and registration; `sync` applies policy and `remove` unregisters without stopping a running server, even with an invalid flag. After removal, true alone cannot recreate an entry; explicit registration is required. A started server stays running if registration fails. Older Cannot inspect Run entry errors can come from Windows PowerShell 5.1 emitting no JSON for a missing value. Updated scripts use a validated object to distinguish absence, values and real errors without an application restart. Status never registers anything; run sync only when you intend to change this machine's entry. WSH, ACL and conflict checks remain; never remove other entries. Linux still needs a working systemd user session.",
      },
      {
        title: "Scheduler & Keep Awake",
        zh: "Node 进程负责 cron scheduler，并在 Windows/macOS 上默认防止空闲休眠；服务器停止或休眠期间不会补跑错过的 schedule。",
        en: "The Node process owns cron scheduling and prevents idle sleep by default on Windows/macOS; missed schedules are not replayed after downtime or sleep.",
      },
      {
        title: "Startup Recovery",
        zh: "启动时依次恢复 Run、回收 Terminal launch、分发通知 backlog，再启动 scheduler。普通托管 Run 被服务重启打断时标记 FAILED；CaseIQ 网页 Run 先保留受影响 Session 的队列占用并在后台按最多两个并发 Session 核对退出回执与落盘结果，不阻塞服务启动或其他无关队列。PENDING 消息保留文本、附件、会话和父链，按依赖/FIFO 顺序恢复，同 Session 串行执行。归档 Work 的待执行消息会取消，不重新执行。",
        en: "Startup recovers Runs, reaps Terminal launches, dispatches notifications, then starts the scheduler. Ordinary managed Runs interrupted by restart become FAILED, while interrupted CaseIQ web Runs reserve their affected Sessions and verify exit/completion receipts in the background (up to two concurrent Sessions) without blocking startup or unrelated queues. PENDING messages retain text, attachments, session and parent chain, recovering in dependency/FIFO order with one Run per Session. Waiting messages for archived Works are cancelled rather than executed.",
      },
      {
        title: "Data & Backup",
        zh: "备份应包括 DATABASE_URL 对应的 SQLite（含排队 Run、配对会话与 Pin 定位信息）、应用 data/（含私有 CaseIQ 运行与会话绑定状态）与后台日志，各 Work 的 Prompt、资源、`work-results-*` 和 `.workboard`（含附件），以及 COPILOT_HOME（默认 ~/.copilot）下的会话历史。Pin 的预览和校验信息不能重建原始正文；源历史改写或替换后可能需要重新 Pin。不能只备份数据库或输出日志来代替原始附件与 session 历史。",
        en: "Back up SQLite at DATABASE_URL, including queued Runs and Pin anchors, app data/logs (including private CaseIQ runtime and session-binding state), each Work's prompts/resources, `work-results-*` outputs and `.workboard` attachments, and original history under COPILOT_HOME (default ~/.copilot). Pin previews/checksums cannot reconstruct conversation text; changed or replaced history can require repinning. Database or output-log backups alone do not replace original attachments and session history.",
      },
      {
        title: "Source Updates & Migrations",
        zh: "Latest source 不表示运行中的后台版本已更新。除了在导航栏版本标签或 Settings → App version & updates 一键更新到最新 `origin/main` 之外，也可在终端执行完整 npm run background:restart 停旧服务、生成 Prisma Client、应用 migration、构建并启动；有活跃 Run 时应先等待结束，避免打断执行。CaseIQ 与配对/多会话新增 WorkSessionPair / WorkSessionSlot 表及 Run.providerId 列，Pin 新增 WorkConversationPin 表，旧的 Run/Steering 附件元数据迁移仍需保留；不重置数据库，旧记录无需补附件、配对或 Pin。登录自启和 --skip-build 不代做迁移或构建。",
        en: "Latest source does not mean a background instance is current. Alongside one-click updates to latest `origin/main` from the NavBar version badge or Settings → App version & updates, a full npm run background:restart stops the old server, generates Prisma Client, applies migrations, builds and starts; wait for active Runs first to avoid interrupting them. CaseIQ and paired/multi-session Work add WorkSessionPair, WorkSessionSlot and Run.providerId, Pins add WorkConversationPin, and older Run/Steering attachment migrations still apply. The database is not reset and older records need no attachment/Pin backfill. Login startup and --skip-build do not migrate or build.",
        code: "npm run background:restart\nnpm run background:status",
      },
      {
        title: "Single-Host Boundary",
        zh: "系统面向单台可信机器和单个 Next.js 实例，不提供跨副本分布式锁。Terminal、Explorer 和系统通知作用于运行服务的主机。",
        en: "The system targets one trusted machine and one Next.js instance, without distributed locking. Terminal, Explorer, and OS notifications act on the server host.",
      },
      {
        title: "Directory Concurrency",
        zh: "同目录并发可能混合修改和 diff；需要归因隔离时使用编号副本或 Experiment variants。",
        en: "Concurrent work in one directory can mix changes and diffs; use numbered copies or Experiment variants when attribution matters.",
      },
    ],
  },
];

export const operationalLimits: BilingualText[] = [
  {
    zh: "New work 名称栏插入所选目录的直接子项名称；Work files 的按钮插入文件或目录的原生绝对路径。两者都只添加引用文字，不读取或上传文件正文，也不自动提交。Prompt、Follow Up / Steer now 的 Add files、粘贴和拖放才保存真实附件。",
    en: "The New work strip inserts immediate names; Work files inserts native absolute file/folder paths. Both add reference text without reading/uploading file contents or automatically submitting. Add files, paste and drop in Prompt, Follow Up / Steer now save actual attachments.",
  },
  {
    zh: "消息附件单文件 25 MiB、每条最多 10 个/100 MiB；专用附件下载支持完整 25 MiB，普通文件预览仍限 16 MiB。传输确认不代表所选模型已理解内容；整页刷新不恢复未发送的浏览器文件草稿。",
    en: "Message attachments allow 25 MiB per file, 10 files and 100 MiB per message. Dedicated downloads support 25 MiB; ordinary previews remain limited to 16 MiB. Acceptance is not model comprehension, and a full reload does not restore unsent browser-file drafts.",
  },
  {
    zh: "First Run in Terminal 只在 Work 尚无任何 Run 时可用，并要求 Windows 与本机/受信任访问。",
    en: "First Run in Terminal is available only before a Work has any Run and requires Windows plus local or explicitly trusted access.",
  },
  {
    zh: "系统通知采用 at-most-once claim；极端情况下若进程在 claim 后崩溃，可能漏一条，但不会重复。",
    en: "System notifications use at-most-once claims; a crash after claim can lose one toast, but it will not be duplicated.",
  },
  {
    zh: "服务运行时会定期保存外部 Terminal 历史。确认终端停止且历史稳定后，通常几秒内收口，期间显示 SYNCING。缺少退出码和完整完成证据时显示 TERMINAL（内部 UNKNOWN），后续可恢复。VS Code 按钮目前仅打开目录，不自动关联原生 Chat session。",
    en: "External Terminal history is checkpointed while the server runs. Once a stop and stable history are confirmed, settlement usually takes a few seconds, with SYNCING displayed meanwhile. Missing exit codes and incomplete evidence show TERMINAL (internally UNKNOWN) for later recovery. VS Code currently opens the folder only, without native Chat session tracking.",
  },
  {
    zh: "大型目录复制会包含依赖、build output、隐藏文件和 Git metadata；执行前检查磁盘空间。",
    en: "Large folder copies include dependencies, build output, hidden files, and Git metadata; check disk capacity first.",
  },
  {
    zh: "SQLite 数据库包含 session、webhook secret 与 token hash，应视为敏感本地数据。",
    en: "The SQLite database contains sessions, webhook secrets, and token hashes and should be treated as sensitive local data.",
  },
];
