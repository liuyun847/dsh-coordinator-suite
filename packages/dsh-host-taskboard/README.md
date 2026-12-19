# dsh-host-taskboard

DSH 宿主插件：任务看板的后端。任务、子任务、待决策项与产物清单由它保存和更新；模型通过它提供的工具读写看板，「任务」页也通过它的接口提交操作。版本 0.1.0，MIT 许可证。

## 安装前必读：不要加入全局 `bundles`

本包的 `cordis.patch.yml` 注册行 id 为 `taskboard`。它**只由协调者预设挂载**。如果把 `dsh-host-taskboard` 加进 `dsh.profile.bundles`，宿主会在顶层再注册一套同名投影/工具/路由。正确布局是：

- `dependencies` 里包含 `dsh-host-taskboard`；
- `dsh.profile.bundles` 里**不包含**它。

本仓库的安装器会自动保持这个布局。浏览器里的看板页面来自另一个包 `dsh-client-ui-taskboard-page`。

## 它做什么

- 把看板（任务、子任务、待决策项、产物清单）写进会话事件流，再由 `taskboard` 会话投影（把会话记录还原成看板状态的数据视图）还原：随会话持久化、随 fork 继承、跨重启重建。
- 向模型注册三个工具：
  - `taskboard_upsert`：新建或更新任务，支持 `addSubtasks` / `updateSubtasks` / `addDecisions` / `dismissDecisions` 等语义化字段，以及一次调用内的临时引用 `ref` / `subtaskRef`；
  - `taskboard_list`：读取活跃任务或指定任务的完整信息；
  - `taskboard_assign_agents`：登记参与任务的代理名单。
- 页面写通道：`/api/taskboard/write`，供「任务」页面提交新建、更新、作答、作废、挂起、归档与贴图等操作。
- 在会话空闲且存在到期的「等模型」条目时推送收口提醒（提醒模型收尾），并支持可选的标题生成（独立调用一次模型，失败时退回本地截取）。

## 看板规则

- 待决策项要交回用户回答，模型不能代填；过时未答的条目用 `dismissDecisions` 标作废，不算替用户作答。
- 改挂起必须给理由；挂起理由失效的条目按完成算，其它写入时放回进行中。
- 标完成须子任务全 `done` 且决策项全定。

收口提醒会重申这三条规则。

## 模型侧文案与兼容性（维护说明）

- 工具说明只保留用途、推荐的新字段、硬约束与常见拒绝原因；旧键仍可调用，但只在参数 schema 标注「旧键已弃用」，不再在描述里教旧格式。
- 文案调整不改变工具 schema、校验、状态机、持久化或提醒触发条件。

## 日志

- 标题生成失败原因：`<DSH_HOME>/profiles/<profile>/logs/taskboard-title.log`（可用环境变量 `DSH_TASKBOARD_TITLE_LOG` 覆盖路径）。
- 提醒注入记录：`<DSH_HOME>/profiles/<profile>/logs/taskboard-inject.log`（可用 `DSH_TASKBOARD_INJECT_LOG` 覆盖）。

均为尽力而为的排障日志，写入失败绝不影响看板主流程。

## 测试

`node --test "test/*.test.mjs"`：198 个用例，覆盖看板状态机、工具校验、HTTP 写通道、标题与提醒。测试只依赖 Node 内置模块。
