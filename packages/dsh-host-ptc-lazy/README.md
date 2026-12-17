# dsh-host-ptc-lazy

DSH 宿主插件：PTC 工具签名按需注入。版本 0.2.0，MIT 许可证。

- 原生 PTC 会话会把整个 SDK 工具签名塞进首请求，本插件在装配阶段把 `tools:sdk` 签名段替换为简短 stub，并在模型真正调用某个工具组时再把对应签名按需注入对话尾部，从而降低首请求 token。
- 由协调者套件内的预设按包名引用：`executor` 与 `cordis-ptc-sub` 的 `ptc-lazy-sdk` 行，以及 `cordis-ptc-sub` 的另一处挂载。**只作为依赖安装**，无需加入 `dsh.profile.bundles`（本包没有需要全局应用的 bundle patch）。
- 配置 `groups`：声明工具组名称、仅用于文档分组的工具名前缀和对应技能名；缺省为空时仍会按核心/组工具拆分签名。
- 可单独在测试或调试中挂载；`peerDependencies` 声明 `@deepseek-ai/cordis ^4.0.1` 由宿主提供。

## 测试

`node --test "test/*.test.mjs"`：18 个用例，仅依赖 Node 内置模块。
