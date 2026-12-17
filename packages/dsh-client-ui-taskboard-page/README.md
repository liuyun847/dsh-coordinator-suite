# dsh-client-ui-taskboard-page

DSH Web 客户端插件：会话视图的「任务」看板页面。版本 0.1.0，MIT 许可证。

- 通过 `conversation.view` 插槽注册页签（id `taskboard`，order 5），在浏览器里渲染任务、子任务、待决策项、回答表单、产物清单与归档/挂起操作。
- 纯客户端包：`lib/index.js` 是空入口（供包解析），实际页面在随仓交付的 `lib/client.js`。
- 数据来自宿主包 `dsh-host-taskboard` 注册的 `taskboard` 会话投影与写通道；没有宿主半身时页面照常加载但显示空看板，不报错。
- `package.json` 声明 `dsh.bundle.patch: ./cordis.patch.yml` 与 `dsh.client`（platform: web，注入 `@deepseek-ai/dsh-client-runtime`）。作为组合包加入 profile 的 `dsh.profile.bundles`。
- `peerDependencies`: `react ^18.2.0`、`@deepseek-ai/cordis ^4.0.1`，由宿主提供。
- 修改 `lib/client.js` 后需重启 DSH 并刷新页面。

## 测试

`node --test "test/*.test.mjs"`：112 个用例，使用 Node 内置模块与本地 mock 渲染，不依赖浏览器。
