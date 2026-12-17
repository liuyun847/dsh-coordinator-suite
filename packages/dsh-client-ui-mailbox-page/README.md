# dsh-client-ui-mailbox-page

DSH 插件：会话视图的「信箱」页——宿主半身 + Web 客户端。版本 0.2.0，MIT 许可证。

## 它做什么

信箱把用户与主会话之间的异步问答按「邮件串」组织：用户发问形成串，主会话回复，未回复时在会话停下后提醒。它和任务板的区别是：任务板记录项目待办，信箱承载对话式来往。

- **宿主半身** `lib/index.js` + `lib/plugin.js` + `lib/mailbox.js`：
  - 会话投影 `mailbox`；
  - 模型工具 `mailbox_list`、`mailbox_read`、`mailbox_reply`、`mailbox_create_thread`（仅主会话可归档问答）、`mailbox_assign_agents`（指派参与代理名单）；
  - 页面写通道 `/api/mailbox/write` 与附件读取 `/api/mailbox/attachment`；
  - 输入整段转发、未回复提醒、相邻重复回复去重，以及短标题生成（失败退回正文首行并记录 `titleError`）。
  - 模型可见文案保持精简：工具描述只留用途、参数规则与关键后果；未回复提醒只给待回复串、回复出口与只能由用户标为已结的边界，不重复整段规则。
- **浏览器半身** `lib/client.js`：注册「信箱」页签（`conversation.view` 插槽）、串列表、消息视图、编辑器、未读提醒、视图记忆与零依赖 Markdown 渲染。此文件是随仓交付的已构建产物，修改后需重启 DSH 并刷新页面。
- 宿主依赖 `@deepseek-ai/dsh-session-store` 与 `@deepseek-ai/dsh-llm` 在 apply 时惰性解析：先尝试裸包名，再回退到 DSH 安装目录里的运行时位置；解析失败只在日志说明并降级宿主半身，页面仍可打开。

## 声明

- `peerDependencies`: `react ^18.2.0`、`@deepseek-ai/cordis ^4.0.1`（由宿主运行时提供，不随本包安装）。
- 运行包自身不需要执行前端构建。

## 日志

- 标题生成日志：`<DSH_HOME>/profiles/<profile>/logs/mailbox-title.log`，可用环境变量 `DSH_MAILBOX_TITLE_LOG` 覆盖路径。

## 测试

`node --test "test/*.test.mjs"`：298 个用例，全部使用 mock 宿主与内置模块，写入被导向临时目录，不触网、不写真实 profile。其中 `test/plugin.test.mjs` 有一条工具文案契约用例：钉住精简后的关键调用规则与总字符预算，防止描述重新膨胀。
