# dsh-coordinator-suite（DSH 协调者套件）

这是一套给 DeepSeek Harness（DSH）用的插件合集。安装到一个独立的 DSH 配置（profile）后，默认的 AI 角色就是「项目协调者」：你把目标交给它，它把工作拆成任务并派给后台子代理并行执行，自己只负责安排、验收和汇报，不直接读文件、跑命令或联网。

装好以后，DSH 的会话视图会多出两个页签：

- **「任务」**：查看任务、子任务、需要你拍板的决策项和产物清单。主会话维护看板，子代理不能直接写板。
- **「信箱」**：你和主会话像邮件串一样异步问答，有未回复提醒和短标题。

套件还带有 `auto` / `auto-fast` 模型路由（按顺序尝试你配置的多个模型通道，失败自动换下一条），以及两个辅助插件：一个在等待子代理时暂停 goal 的自动续轮，避免空烧额度；另一个减少 PTC 会话首个请求的 token 消耗。不熟悉这些词可以先看下面的词表。

**给谁用？** 已经安装了 DSH 0.3.0-rc.3，想把多步骤工作交给 AI，同时希望过程看得见、结果能核对的人。

**装好是什么样？** 在一个干净的 DSH 0.3.0-rc.3 上，克隆本仓库并把套件装进一个新 profile，重启一次就能直接使用。不需要手工修补绝对路径，不需要另拷预设，也不依赖原开发机的任何文件——这是本套件要达到的安装目标。

**下一步**：按「快速开始」操作。需要 DSH 0.3.0-rc.3、Node.js 24.x、pnpm 11.x 和 Git；模型凭据至少准备一条。

> 界面预览截图待补，位置见 [docs/screenshots/README.md](docs/screenshots/README.md)。本仓库不伪造截图。
>
> 本项目为非官方社区项目，与 DeepSeek 无隶属、合作或背书关系。上游 DSH 的 MIT 版权声明与完整许可文本见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 先认识几个词

熟悉 DSH 的读者可以跳过这张表。

| 词 | 在这里指什么 |
|---|---|
| 预设（preset） | 规定一个 AI 角色怎么说话、能用哪些工具、怎么做事。本套件有 `coordinator`、`executor`、`cordis-ptc-sub` 三个预设。 |
| 主会话 / 子代理 | 主会话是你直接对话的那个会话；子代理是主会话用 `subagent` 工具派出去的独立 AI 会话，在后台执行任务，完成后把结果交回。 |
| profile | DSH 的一套独立配置与数据入口，用 `dsh --profile <名字>` 选择。每个 profile 互不影响。 |
| bundle | 随 profile 启动一起加载的插件包，记在 `dsh.profile.bundles` 里。本套件的安装器会替你写对，通常不用手改。 |
| goal | DSH 里可以自动继续下一轮的目标；会话停下来等待时，goal 机制可能再次唤醒它。 |
| PTC | DSH 的一种会话模式：模型写代码调用工具，工具说明（签名）会随请求发给模型。 |
| token | 模型按 token 计量处理了多少文本；发给模型的工具说明也占 token。 |
| 宿主端 / 浏览器端 | DSH 主程序里运行的后端部分叫宿主端；在浏览器页面里运行的界面部分叫浏览器端。二者通过接口配合。 |

## 它带来什么

- **默认预设「项目协调者」（`coordinator`）**：只有对话、任务板与派活工具，执行全部交给子代理。能并行就并行；派完就结束本轮，不在前台阻塞等待，靠完成通知、来信和定时提醒被唤醒。预设本身不含 shell、文件读写与联网工具。
- **两个内部子代理预设**：`executor` 负责业务执行工作（改业务代码、构建测试、文档、资料查询等），可递归派 8 层；`cordis-ptc-sub` 专门修改 DSH 自身（插件、工具、界面、预设、宿主行为）。它们都注册在预设注册表里，但不出现在用户手动选择的预设列表中，只由协调者的 `subagent` 工具按名选用。
- **任务看板**：会话视图里的「任务」页。任务与子任务、待用户拍板的决策项、产物清单都记在会话里（DSH 的会话事件流）；主会话通过 `taskboard_upsert` / `taskboard_list` 维护，子代理没有写板工具。子任务有未答决策项时不允许标完成，挂起必须写理由。
- **信箱**：会话视图里的「信箱」页。用户与主会话可以像邮件串一样异步来回；模型工具包括 `mailbox_list` / `mailbox_read` / `mailbox_reply` / `mailbox_create_thread` / `mailbox_assign_agents`，带输入转发、未回复提醒与短标题。
- **Auto / Auto Fast 模型**：`dsh-llm-auto` 注册 `auto` 与 `auto-fast` 两个复合模型。它们按配置顺序尝试多个 provider（模型提供方）+ model（模型）通道：瞬时错误先原地重试；失败或未配置凭据的通道自动切到下一跳。插件还会按额度给通道排序、记住需要暂时跳过的通道（冷却），环境可用时把冷却记录保存到磁盘。`auto-fast` 对订阅通道使用更快档位的模型，其余通道与 `auto` 相同。
- **防空转闸门**：`dsh-host-goal-subagent-gate` 在还有后台子代理运行时暂停 goal 的自动续轮，避免协调者一边等结果、一边被 goal 反复唤醒而白烧额度；等名下没有在运行的子代理时再放行。
- **按需注入的 PTC 签名**：`dsh-host-ptc-lazy` 把 PTC 会话首个请求里的整套 SDK 工具签名换成一个简短占位，等模型真正调用某个工具组时，再把对应签名补进对话尾部。这样首个请求只带占位，能降低首请求 token。

## 包含哪些包

| 包 | 版本 | 作用 | 安装方式 |
|---|---|---|---|
| `dsh-agent-preset-coordinator` | 1.1.0 | `coordinator`、`executor`、`cordis-ptc-sub` 三个预设；协调者专用 `subagent` 工具（支持 `taskId` 关联与 `agent_preset` 选择）；随包技能 `project-coordination` | 加入 `bundles` |
| `dsh-llm-auto` | 0.12.0 | `auto` / `auto-fast` 模型路由与设置面板客户端；原 MIT 项目，本仓库保留其许可证 | 加入 `bundles` |
| `dsh-client-ui-mailbox-page` | 0.2.0 | 信箱页的宿主端（保存信箱状态、提供 5 个模型工具与页面提交接口、提醒和短标题）与浏览器页面 | 加入 `bundles` |
| `dsh-client-ui-taskboard-page` | 0.1.0 | 任务看板浏览器页面（纯客户端，已随仓交付构建产物） | 加入 `bundles` |
| `dsh-host-goal-subagent-gate` | 0.2.2 | 子代理运行时暂停 goal 的自动续轮，避免等待时空转；在 DSH 0.3.0-rc.3 下按插件自己记录的归属表和会话父链判断子代理归属 | 加入 `bundles` |
| `dsh-host-agent-preset-hide` | 0.1.0 | 把内部的 `executor` 与 `cordis-ptc-sub` 预设从用户手动选择的列表中隐藏；注册和按名派活不受影响 | 加入 `bundles` |
| `dsh-host-taskboard` | 0.1.0 | 任务看板的宿主端：保存看板并随会话恢复，提供模型工具与页面写入接口，在会话空闲时提醒模型收尾 | **只装依赖，不进全局 `bundles`** |
| `dsh-host-ptc-lazy` | 0.2.0 | PTC 工具说明按需注入的运行库：首个请求先放简短占位，用到某组工具时再补完整说明 | **只装依赖，不进全局 `bundles`** |

为什么后两个包不加入全局 `bundles`：`dsh-host-taskboard` 的注册行已经写在协调者预设里，作为全局组合包再加入会在顶层重复注册第二套看板；`dsh-host-ptc-lazy` 只由预设里的插件行按包名加载，本身没有需要应用到 profile 的补丁。安装器会保证这两个包存在于 `dependencies`、但不在 `dsh.profile.bundles`。

## 环境要求

- **DeepSeek Harness 0.3.0-rc.3**（只在此版本上验证；其他版本未验证，升级后请先看启动日志）。
- **Node.js 24.x**（脚本与单元测试使用内置 `node:test`；本仓库运行脚本不依赖第三方 npm 包）。
- **pnpm 11.x**（安装器通过 DSH 自带的插件安装入口调用 pnpm）。
- **Git**。
- 运行平台：**Windows 已验证**；Linux / macOS 的路径与换行已按跨平台方式编写，但未在真实 DSH 上运行验证。

## 快速开始

### 1. 获取仓库

```bash
git clone https://github.com/liuyun847/dsh-coordinator-suite.git
cd dsh-coordinator-suite
```

本仓库随仓交付了客户端所需的 `lib/client.js` 与图标，不需要前端构建步骤。

### 2. 安装到一个新 profile

推荐先装到独立的自定义 profile（例如 `suite`），不要拿正在使用的 profile 试装。安装器**要求显式指定目标**，避免在 DSH 会话里继承的环境变量误改现役 profile。

```bash
# 默认使用当前用户的 ~/.dsh；profile 不存在时安装器会用内置的 web 模板创建它
node scripts/install.mjs --profile suite

# 或者指定独立的 DSH_HOME（数据、日志、会话都落在该目录下）
node scripts/install.mjs --profile suite --dsh-home D:\dsh-suite-home
```

- `--profile <名字>`（或 `--profile-dir <目录>`）必须显式传入。环境变量 `DSH_HOME` 仍可用于指定数据目录，但 **`DSH_PROFILE` 不会自动成为目标**：在 DSH 会话里继承到 `DSH_PROFILE=desktop` 时，直接无参运行会安全拒绝并提示，不写任何文件。
- 目标解析为 `desktop`（例如 `--profile desktop`，或 `--profile-dir` 指向名为 `desktop` 的目录）时**默认拒绝**；即使显式指定，也必须在命令行再加 `--allow-desktop` 才允许写入。安装器不会默认触碰或推荐现役 `desktop` profile；本仓库的验证都在临时 `DSH_HOME` 下的自定义 profile 完成。
- 只设置数据目录、仍然显式给出 profile 名称的示例：

```powershell
$env:DSH_HOME = "D:\dsh-suite-home"
node scripts/install.mjs --profile suite
```

```bash
DSH_HOME=/path/to/dsh-home node scripts/install.mjs --profile suite
```

安装器会做这些事：

1. 在目标 profile 的 `package.json` 写入 8 个 `link:` 依赖，指向本仓库 `packages/` 下的源码目录（不下载注册表包，升级时 `git pull` 后重启 DSH 即可）。
2. 把 6 个组合包追加进 `dsh.profile.bundles`，并确保两个只做依赖的包不在其中。
3. 仅当 profile 的 `cordis.patch.yml` 还没有 `agent-default-model` 行时，追加默认模型覆盖 `provider: auto` / `model: auto` / `reasoningEffort: max`。已有自定义默认模型时原样保留，不覆盖任何其它配置。
4. 写入前把将修改的 `package.json`、`cordis.patch.yml`（以及存在的 `pnpm-lock.yaml`）备份到 `<profile>/.dsh-suite-backup/<UTC 时间戳>/`，并写一份 `manifest.json`。
5. 调用 `dsh plugin --profile <名字> install` 完成链接安装。护栏检查（安装前的安全检查）在创建 profile、备份与写入之前执行，被拒绝时（含 `--dry-run`）不落盘。

安装器可以重复运行（幂等）：不会重复追加 bundles 或默认模型，也不会新建无意义的备份。常用选项：

```bash
node scripts/install.mjs --profile suite --dry-run       # 只打印计划，不写文件、不安装
node scripts/install.mjs --profile suite --skip-install  # 只改配置，不执行依赖安装
node scripts/install.mjs --profile desktop --allow-desktop --dry-run  # 仅显式 opt-in 才允许指向 desktop；仍建议先用 --dry-run
node scripts/install.mjs --help
```

如果目标 profile 里已有同名但来源不同的依赖，安装器默认拒绝并保持零修改；确认要改指本仓库时加 `--replace-existing`。也支持 `--profile-dir <目录>` 直接指定 profile 目录（这种布局下用 `pnpm install`），`--create-from <模板>` 指定创建新 profile 用的内置模板（默认 `web`）。`--allow-desktop` 只解除 desktop 目标护栏，不会代替显式的 `--profile` / `--profile-dir`。

> 如果目标 profile 正被 DSH 使用，请先退出 DSH 再运行安装器，完成后再启动。安装器不会修改 DSH 安装目录，也不会碰你没有指定的 profile。

### 3. 配置模型凭据（必需）

套件不包含任何凭据，也不会读取或复制你机器上的密钥。模型调用需要至少一条可用通道；`auto` 默认按下面 1 → 2 → 3 的顺序回退，不需要每条都配。

| 通道 / 默认回退顺序 | 凭据来源 | 说明 |
|---|---|---|
| 1. `commandcode`（Command Code 订阅） | 环境变量 `CMD_API_KEY` | 可选。除环境变量外，还需要在 profile 里定义该 provider，见下方可选模板 |
| 2. `opencode-go`（OpenCode Go 订阅） | 环境变量 `OPENCODE_API_KEY` | 可选。同样需要 provider 定义 |
| 3. `deepseek-official`（DeepSeek 官方） | 环境变量 `DEEPSEEK_API_KEY`，或在 DSH 里登录 DeepSeek 账号 | 最后一跳；未配前两跳时只靠这一条即可工作 |

- `auto-fast` 复用同一份配置链与同一批凭据，不需要额外 key；它把订阅通道的模型换成对应的 fast 版本，官方通道保持原样。
- 没有配置的通道会在请求时失败（例如缺凭据、provider 不存在），`auto` 会按顺序自动回退到下一跳；**如果一条可用凭据都没有，模型列表与插件仍会正常加载，但实际对话请求会失败**，这是预期行为。
- 只想用官方模型：在启动 DSH 的环境里设置 `DEEPSEEK_API_KEY`，或在 DSH 界面完成 DeepSeek 账号登录即可。

要使用前两跳的订阅通道，仓库提供了一份可选的 provider 定义 [examples/providers.optional.yml](examples/providers.optional.yml)（只含 Command Code 与 OpenCode Go，不含任何密钥）：

```bash
# 启动时叠加；不改 profile 文件
dsh --profile suite --patch ./examples/providers.optional.yml
```

也可以在 DSH 启动前设置 `CMD_API_KEY` / `OPENCODE_API_KEY` 后重启，并把该文件里的 `providers` 合并进 profile 的 `cordis.patch.yml` 中 `llm-pi-ai` 行。环境变量只在进程启动时读取，修改后需要重启 DSH。

### 4. 启动并确认安装成功

```bash
dsh --profile suite
```

- 在一个全新的数据目录里，这等价于启动 DSH 的 Web UI；日志会打印带一次性 token 的本地地址。也可以加 `--no-open`、`--port <端口>`、`--host 127.0.0.1` 控制。
- 启动日志里应能看到 `goal-subagent-gate`、`preset-hide`、`ptc-lazy-sdk`、`mailbox`、`taskboard` 的加载行；不应出现 `skipping profile bundle` 或插件挂载失败。
- 打开界面后，右下角的预设选择器应默认是「项目协调者」；「任务」与「信箱」应作为会话视图页签出现；模型选择器里应有 `Auto` 与 `Auto Fast`。
- `GET /api/llm-auto/routes` 与 `GET /api/llm-auto/routes?entry=auto-fast` 会返回当前回退链、重试策略与额度状态（需要页面会话的授权，与 DSH 页面使用同一登录态）。

只做静态组合检查可以用：

```bash
dsh --profile suite --dump-config
```

## 维护者：自检与测试

只使用套件时不需要运行这一节。改过仓库或准备提交时，在仓库根目录运行：

```bash
node scripts/verify-tree.mjs    # 清单/入口/导出/文件白名单与全部 JS 语法检查
node scripts/scan-sensitive.mjs # 脱敏阻断项扫描（本机路径、用户名、真实密钥格式、内部文件）
node scripts/run-tests.mjs      # 能直接运行的包单测；缺少 DSH 运行时依赖的包会明确 SKIP
```

- 七个只依赖 Node 内置模块或本地 mock 的测试套件（协调者预设 5、信箱 298、任务板 198、任务看板页 112、goal 闸门 55、预设隐藏 8、PTC 懒加载 18）可以直接运行，合计 694 个用例；分项清单与运行方式见 [docs/TESTING.md](docs/TESTING.md)。
- 根脚本还会先运行 31 个脚本自测：扫描器自测 25 个、安装器护栏自测 6 个。前者用旧内部标识样例确认会被阻断；后者确认无参、继承 `desktop` 或显式指向 `desktop` 时都会安全拒绝，`--dry-run` 不创建 profile、不落盘。加上七个包的 694 个，根脚本共运行 725 个用例。
- `dsh-llm-auto` 的 390 个用例需要 DSH 安装包里的 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-storage-domain` 等运行时依赖，需另备环境独立运行，不计入上面的 694 个，也不在根脚本的 725 个内。仓库本身不提交这些依赖；安装 DSH 后如何运行见 [docs/TESTING.md](docs/TESTING.md)。
- 面向公开仓库的 CI 配置在 [.github/workflows/check.yml](.github/workflows/check.yml)，执行结构校验、脱敏扫描、自测与可直接运行的包测试。

## 常见问题

**启动后模型选择器没有 Auto / Auto Fast？**

先确认 `dsh-llm-auto` 在目标 profile 的 `dsh.profile.bundles` 中，并且安装后重启过 DSH。

检查注册是否成功时要注意：`llm-auto` 的注册日志走 DSH 宿主 logger，标准隔离实例的 stdout 不会打印 `auto: 已注册路由`，所以不能凭 stdout 没有这行就判定失败。请改为访问下面两个 HTTP 端点：

- `GET /api/llm-auto/routes` 应返回 `200`、`provider=auto`、`model=auto`；
- `GET /api/llm-auto/routes?entry=auto-fast` 应返回 `200`、`provider=auto-fast`、`model=auto-fast`；
- 返回内容的 `ordering.persist.status=ready`；没有凭据时 quota 显示 `no-credential` 属正常。

若出现 404，或启动日志提示跳过 bundle，再检查 `dsh.profile.bundles` 后重启。

**「任务」页是空的，或者模型说没有 taskboard 工具？**

任务看板的宿主端 `dsh-host-taskboard` 由协调者预设按包名挂载，必须作为依赖存在于 profile 中，但**不要**把 `dsh-host-taskboard` 加进 `dsh.profile.bundles`。安装器已经写好正确布局；如果你手动执行过 `dsh plugin add` 并让它自动加入了 `bundles`，重新跑一次安装器即可清理。

**默认模型没有变成 Auto？**

安装器只在 profile 原来没有 `agent-default-model` 行时追加。如果你的 `cordis.patch.yml` 里已经自己设置过默认模型，套件会尊重它；想切换成 Auto，请手动把那一行改成 `provider: auto` / `model: auto`（可带 `reasoningEffort: max`）并重启。

**日志里出现 `auto: 冷却域声明不可用`？**

这表示当前环境拿不到可选的 `dsh-storage-domain` / `zod`，冷却表会自动退回纯内存模式：功能仍可用，只是 DSH 重启后冷却记录清空。在标准 DSH 0.3.0-rc.3 安装里，插件会从安装目录的 `app.asar` 内解析这两个包，通常不会出现该提示。

**给任务生成短标题会额外调用模型吗？**

会。用户没填主题的新任务或新信箱串，会用一次独立的短模型调用生成标题；模型不可用时会退回正文首行或截断主题词，不影响建任务与通信。

**已有的 profile 能直接安装吗？**

可以，安装器会先备份将要修改的文件。但如果这个 profile 里已有旧版本的同名依赖指向别的目录，默认会拒绝；确认后再加 `--replace-existing`。不要在 DSH 运行时执行安装。

**升级套件怎么更新？**

在仓库目录 `git pull`，然后重启对应 profile 的 DSH 即可（依赖是 `link:` 直接指向仓库包目录）。如果新增了包或改了默认模型缺省，重新运行一次 `node scripts/install.mjs --profile <名字>` 再重启。

## 可选内容与未打包的插件

[extras/README.md](extras/README.md) 说明哪些可选插件没有纳入首版以及原因。默认安装只包含上表中的 8 个包，不包含工具白名单闸门、提示音、桌面重启等额外插件。

## 目录结构

```text
dsh-coordinator-suite/
├─ packages/                     8 个可安装包（源码即交付物）
│  ├─ dsh-agent-preset-coordinator/
│  ├─ dsh-host-taskboard/
│  ├─ dsh-host-ptc-lazy/
│  ├─ dsh-client-ui-mailbox-page/
│  ├─ dsh-client-ui-taskboard-page/
│  ├─ dsh-llm-auto/
│  ├─ dsh-host-goal-subagent-gate/
│  └─ dsh-host-agent-preset-hide/
├─ scripts/                      install / verify-tree / scan-sensitive / run-tests
├─ examples/providers.optional.yml
├─ extras/README.md              未纳入首版的可选项说明
├─ docs/                         TESTING 与截图占位
├─ .github/workflows/check.yml   仓库自检 CI
├─ package.json / pnpm-workspace.yaml
├─ LICENSE / THIRD-PARTY-NOTICES.md
└─ README.md
```

## 许可与来源

- 本仓库自写代码与文档以根目录 [LICENSE](LICENSE) 的 MIT 许可证发布，版权人为 `liuyun847`（2026）。
- `packages/dsh-llm-auto` 是原作者 `liuyun847` 的既有 MIT 项目，本仓库保留其原始 [LICENSE](packages/dsh-llm-auto/LICENSE)；其余包由根许可证覆盖。
- 协调者/执行子代理/创造模式子代理的预设结构参考了 DSH 0.3.0-rc.3 随安装包提供的 `standard` / `cordis` / `ptc` 预设配置并做了改写；仓库**没有**打包 DSH 安装包里的上游技能文本或上游源码。子代理预设的 `skill-filesystem` 行在运行时按官方同款解析式从已安装的 DSH 读取技能目录。
- 已核对的 DSH 0.3.0-rc.3 上游包（`@deepseek-ai/dsh-sdk-preset`、`dsh-agent-preset`、`dsh-persona`、`dsh-skill-filesystem` 等）声明 MIT 许可证，随包 LICENSE 为 `Copyright (c) 2026 DeepSeek` 的 MIT 全文。依 MIT 署名要求，[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 已收录该版权声明、完整许可文本与改写范围说明。
- 本项目为非官方社区项目，与 DeepSeek 无隶属、合作或背书关系；DeepSeek Harness 及其 `@deepseek-ai/*` 包属于其各自权利人，本仓库不包含也不重新分发它们的程序或安装包。

## English summary

`dsh-coordinator-suite` is an independently installable monorepo for DeepSeek Harness (DSH). It provides a coordinator agent preset with executor and PTC-subagent presets, a shared taskboard (host + Web page), an async mailbox page, `auto` / `auto-fast` fallback model routing, a goal/subagent anti-spin gate, and lazy PTC tool signatures.

Tested on DSH 0.3.0-rc.3 with Node 24 and pnpm 11 on Windows. In a clean profile, run `node scripts/install.mjs --profile <name>`: the profile must be explicit, and desktop targets require an explicit opt-in. Configure at least one model credential before chatting. This is an unofficial community project, not affiliated with or endorsed by DeepSeek. MIT licensed; see LICENSE and THIRD-PARTY-NOTICES.md for the DeepSeek MIT notice.
