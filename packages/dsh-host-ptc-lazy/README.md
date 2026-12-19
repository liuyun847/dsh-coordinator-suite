# dsh-host-ptc-lazy

DSH 宿主插件：减少 PTC 会话首个请求里的工具说明体积。版本 0.2.0，MIT 许可证。

PTC 会话的原生做法是把整个 SDK 工具签名（工具的名称、参数与用法说明）都放进首个请求。本插件在装配请求的阶段把 `tools:sdk` 签名段换成一个简短的 stub（占位），等模型真正调用某个工具组时，再把对应签名按需注入对话尾部。这样首个请求只带占位，从而降低首请求的 token。

## 安装方式

本包是给预设引用的运行库，**只作为依赖安装**，无需加入 `dsh.profile.bundles`（本包没有需要全局应用的 bundle patch）。

协调者套件内的预设已按包名引用它：`executor` 与 `cordis-ptc-sub` 的 `ptc-lazy-sdk` 行，以及 `cordis-ptc-sub` 的另一处挂载。

## 配置

`groups` 声明工具组名称、仅用于文档分组的工具名前缀和对应技能名；缺省为空时，仍会按核心工具/组工具拆分签名。

## 调试与测试

可单独在测试或调试中挂载；`peerDependencies` 声明 `@deepseek-ai/cordis ^4.0.1`，由宿主提供。

`node --test "test/*.test.mjs"`：18 个用例，仅依赖 Node 内置模块。
