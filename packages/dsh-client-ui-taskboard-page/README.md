# dsh-client-ui-taskboard-page

DSH Web 客户端的任务看板页面：在会话视图里增加「任务」页。版本 0.1.0，MIT 许可证。

## 页面上能做什么

在「任务」页可以查看任务、子任务、待决策项及回答表单、产物清单，也可以归档或挂起任务。页面负责显示这些内容，并把你提交的操作送回宿主。

页面数据来自宿主包 `dsh-host-taskboard` 注册的 `taskboard` 会话投影与写通道（会话投影把会话记录还原成看板状态；写通道是页面向后端提交操作的接口）。缺少宿主包时页面照常加载，但显示空看板，不报错。

## 接入与维护

- 页面通过 `conversation.view` 插槽注册页签（id `taskboard`，order 5）——`conversation.view` 是 DSH 会话视图提供的页签扩展点。
- 纯客户端包：`lib/index.js` 是空入口（供包解析），实际页面在随仓交付的 `lib/client.js`。
- `package.json` 声明 `dsh.bundle.patch: ./cordis.patch.yml` 与 `dsh.client`（platform: web，注入 `@deepseek-ai/dsh-client-runtime`）。作为组合包加入 profile 的 `dsh.profile.bundles`。
- `peerDependencies`: `react ^18.2.0`、`@deepseek-ai/cordis ^4.0.1`，由宿主提供。
- 修改 `lib/client.js` 后需重启 DSH 并刷新页面。

## 测试

`node --test "test/*.test.mjs"`：112 个用例，使用 Node 内置模块与本地 mock 渲染，不依赖浏览器。
