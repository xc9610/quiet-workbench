# Asterism · 星序

Asterism is a local-first Obsidian workspace that turns projects, tasks, clients,
suppliers, meetings, and knowledge into a freely composed personal constellation
without moving business data out of Markdown files.

## Safety model

- The first launch is read-only.
- Business writes must be enabled explicitly in settings.
- Multi-file changes use preflight checks, receipts, and compensating restore.
- Configured template files are protected by the transaction layer and are always read-only.
- The plugin has no telemetry, accounts, network calls, or self-updater.

## Local installation

Run `pnpm install && pnpm verify`, then copy `main.js`, `manifest.json`, and
`styles.css` into `<vault>/.obsidian/plugins/quiet-workbench/`.

## 使用流程

1. 在 Obsidian 的「第三方插件」中启用 Asterism。
2. 先运行命令「刷新索引并运行诊断」；初始状态不会写入业务笔记。
3. 用 Ribbon 图标打开完整工作台，用命令「打开上下文侧栏」打开右侧面板。
4. 核对目录、模板和字段别名后，在插件设置中二次确认启用写入。
5. 「启动时打开 Asterism」默认启用：工作区就绪后自动复用或打开工作台，不关闭其他笔记。
6. 原 `Workbench.md` 和 `Workbench Panel.md` 不会自动删除，可继续作为回退入口。

工作台只有一个自由页面，不再区分“今日执行 / 项目管理 / 知识整理”。升级时会把
上次使用的布局复制为唯一可见工作台，旧布局仅作为兼容备份保留。常规模式只显示业务
组件；点击顶部「编辑布局」后才显示添加、拖动、缩放、设置、折叠和隐藏操作。桌面端
可拖动和缩放，移动端使用排序、折叠和隐藏。布局撤销与业务事务撤销相互独立。
工作台的「新建项目笔记」使用分区表单，默认保存到 `10_业务_Business/04_方案资产_SolutionAssets`；
项目优先、客户补充，并支持按名称、状态、元数据或路径输入搜索。会议和供应商等关联对象
也使用同一套可检索选择器，不再依赖长下拉菜单。
所有工作台弹窗共用同一套视口内滚动、字段尺寸与操作区规则，长表单不会再溢出弹窗。
项目审阅只选择一次审阅结论，项目状态由结论自动联动；审阅页可直接完成、改期或调整
未完成任务的优先级，并同时呈现关联会议与方案资产。
工作台采用四列有序卡片网格，列宽与行高分别计算：`1×1` 是紧凑卡片，不再被强制成
近似正方形。速记、快捷操作和活动热力图的新建实例默认只占一行；升级到 `0.7.0`
时也会安全压缩这些旧实例，完整迁移前布局仍保留为兼容备份。

组件库采用 Apex 式的「组件类型 + 实例配置 + 推荐预设」模型。列表、看板、日历、
四象限、时间线、指标、详情、关系、选择器和快捷操作是可复用的组件类型；今日焦点、
等待事项、周任务、项目风险、项目健康度等是创建实例时可选的预设，不是在一个组件
里切换的标签页。相同类型可以重复添加，每个实例分别保存名称、数据源、数据范围、
客户、项目类型、任务来源和显示数量。旧的任务/项目功能组件会在加载布局时迁移为
对应类型和预设，原位置、尺寸与已有筛选配置保留。

项目组件共享同一个工作台内的项目选择状态。项目选择器负责搜索并发布当前项目；
项目摘要显示客户、类型、状态、阶段、目标日期、最近更新和明确下一步；项目健康度
根据目标日期、更新时间和任务逾期/积压情况生成只读信号；项目进度显示完成率、
未完成、逾期和未来 7 天任务数量。这些指标不回写项目文件，也不要求修改现有模板。

客户、会议和供应商同样以既有组件类型提供独立预设：列表、状态看板、日期视图、
详情、关系、选择器和快捷操作。会议行动支持批量迁移、逐条回执、幂等重跑和失败后
继续恢复。知识处理除了状态与项目关联，还支持先生成完整预览，再通过双文件事务创建
正式知识笔记；已有模板始终只读，留空时使用插件内置安全模板。

侧栏布局可在设置页用可视化控件添加、排序、隐藏、折叠和移除组件，原始 JSON 仍作为
高级导入/导出入口。YOLO 今日秘书和速记整理在打开对话前都会显示提示词预览；预览步骤
不修改 Markdown，用户确认后才复制提示词并调用公开命令。
侧栏会按工作台、任务看板、项目、客户、供应商、会议、知识和普通笔记自动切换独立布局；
在命令面板运行「Asterism: 打开上下文侧栏」即可打开，之后可固定在右侧。每个上下文布局
都可以在设置页单独调整，不会改写当前笔记或业务模板。

今日执行中的「今日焦点」支持全部、逾期、今天和高优先快捷视图，并可按任务来源、
项目类型、客户、优先级和完成状态组合筛选。客户筛选使用可搜索、多选的选择器；
筛选条件只保存在布局配置中，不写入业务 Markdown。

「速记」使用独立的 `Asterism 速记.md`。每次输入会作为独立条目，
按本地日期分组并自动增加 `HH:mm` 时间戳；旧的无时间戳速记仍可读取。内容追加到设置中
配置的 Markdown 文件，走同一套冲突检查、事务回执和撤销机制。YOLO 按钮是可选增强：
可以从速记组件直接打开对应的 Markdown 文件；YOLO 按钮会打开当前速记并复制安全整理说明，
不访问其插件实例或内部 API；未安装 YOLO 时其他功能
继续正常运行。

独立「任务」页面可通过 Ribbon 的任务图标或命令「打开任务（列表 / 看板 / 月历）」进入，
默认采用紧凑列表，支持按项目与 Markdown 小节分组、搜索（Cmd/Ctrl+F）、展开详情及专注模式。
清单包括今天、接下来、可推进、等待、待重新安排、截止逾期、已完成和已取消；
错过计划日期只显示待重新安排，不等于超过截止日期。快速安排今天、明天或一周后仅调整计划日期。
正式任务可预检后调整到另一个项目或客户，连同子任务与备注整体移动；来源留下可追溯链接，支持事务撤销。
速记与 AI 整理流程不变，不另设手工待整理收件箱。
同一页可切换列表、看板与月历，共用来源和搜索筛选。看板支持按日期或状态分栏；
月历默认按计划日期优先、没有计划日期时使用截止日期，也可单独查看计划或截止日期。
每天显示前三项，“更多”展开当天全部任务；窄屏显示按日期分组的列表。无日期任务
仍留在看板。命令「打开任务月历」和工作台任务日历的展开按钮都复用此页面。
三种视图均支持勾选完成 `[x]`、取消任务 `[-]`、恢复未完成 `[ ]`、改期、优先级及
会议草稿迁移。已取消任务与已完成任务分开显示，取消保留原文、日期和块 ID；
所有写入沿用修订检查、事务回执及撤销。右侧上下文面板同时显示全局未来 7 天
（含逾期）待办和当前笔记相关任务。

日程联动使用 Full Calendar Remastered 的公开授权 API，不读取其私有内部状态。
「日程总览」合并 Tasks 计划、会议日期和 Full Calendar 外部事件；外部事件只读，
点击后进入完整日历。任务的「安排」操作只写入 Tasks 的 ⏳ 计划日期，原有 📅 截止日期
保持不变；需要具体时间块时，在 Full Calendar 中继续拖放。首次使用会显示授权请求，
Full Calendar 未安装、未授权或暂时停用时，Asterism 的项目、任务和会议功能仍可独立运行。

独立「项目审阅」页面可通过 Ribbon、工作台 Hero、侧栏快捷入口或命令打开。页面按
主动送审、到期复审、任务逾期或缺少下一步建立候选队列，一次集中展示项目事实、健康信号、任务、
等待项与关联会议。选择结论后先显示写入预览；确认后只更新目标项目的审阅字段，并在
既有「推进记录」追加一条可追溯记录。页面中的「YOLO 审阅」会复制当前页面的结构化字段、
任务摘要、会议标题和统计，并打开当前项目的 YOLO 新对话。`project-review` Skill 默认启用；
粘贴发送后可以持续追问、补充证据和讨论结论，不再依赖一次性 Agent API。对话默认只读，
需要修改时必须先给出差异预览并由用户确认。
项目、会议和审议模板始终保持只读。

会议行动项迁移完成后，来源会议任务会被勾选并写入迁移标记，目标项目或客户会
得到带稳定 block ID 的新任务。迁移后的目标任务可直接在任务看板中确认。

## Data compatibility

- Task scopes: `project`, `client`, and `meeting-draft`.
- Canonical client fields: `organization_type`, `business_domains`,
  `relationship_status`, and `followup_date`.
- Knowledge states: 待处理、待沉淀、待读、已归档、重复.
- Templater compatibility is deliberately limited to `tp.file.title` and
  `tp.date.now(...)`; arbitrary template JavaScript is never executed.

## GitHub and approval

GitHub is not required for local installation and local use does not need
Obsidian approval. A local Git repository is sufficient for private versioning.

For beta distribution, publish versioned GitHub Releases and optionally use
BRAT. For the official Community directory, the source must be reviewable on
GitHub and the repository root must contain `README.md`, `LICENSE`, and
`manifest.json`. The release tag must exactly match `manifest.version` (for
example `0.1.0`, not `v0.1.0`) and attach `main.js`, `manifest.json`, and
`styles.css`. Initial listing requires Obsidian's automated review. Later
versions use matching GitHub Releases and continue to receive security scans.

## Development

Use a separate test vault containing only fictitious data. Node.js 22 LTS and
pnpm are the supported development toolchain.
