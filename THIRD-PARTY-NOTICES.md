# 第三方声明与来源说明

本仓库以 MIT 许可证发布自写代码与文档（见根目录 LICENSE）。以下事项需要一并阅读。

> 本项目是非官方社区项目，与 DeepSeek 没有隶属、合作或背书关系。DeepSeek、DeepSeek Harness 及相关名称、标识归其权利人所有。

## dsh-llm-auto

- `packages/dsh-llm-auto` 是原作者 `liuyun847` 的既有项目，按 MIT 许可证发布。
- 仓库保留其原始 `packages/dsh-llm-auto/LICENSE`（Copyright (c) 2026 liuyun847）。本仓库对该包的修改（脱敏、依赖解析回退、文档整理、测试整理）同样按 MIT 发布。
- 其 `package.json` 的 `repository` 元数据指向本仓库的 `packages/dsh-llm-auto` 目录。

## DeepSeek Harness 与内置预设（MIT，已附声明）

- DeepSeek Harness（DSH）及其 `@deepseek-ai/*` 包属于其各自权利人。本仓库不包含、不重新分发 DSH 的程序、安装包、上游源码或上游技能文本。
- 经核对已安装的 DSH 0.3.0-rc.3 中的 `@deepseek-ai/dsh-sdk-preset`、`@deepseek-ai/dsh-agent-preset`、`@deepseek-ai/dsh-persona`、`@deepseek-ai/dsh-skill-filesystem` 等包：其 `package.json` 声明 `license: MIT`，随包 LICENSE 为 `Copyright (c) 2026 DeepSeek` 的 MIT 全文。
- **改写范围**：`dsh-agent-preset-coordinator` 的三个预设（`coordinator`、`executor`、`cordis-ptc-sub`）在结构上参考了 `@deepseek-ai/dsh-sdk-preset` 提供的 `standard`、`cordis`、`ptc` 预设并做了改写——包括预设声明和插件行/插件组的组织方式、工具面配置骨架、默认预设与工具替换等；人格正文、说明文字、委派/任务板/信箱行为与随包技能由本项目另行撰写和维护。原始上游文件未随本仓库分发。
- `cordis-ptc-sub` 预设的 `skill-filesystem` 行在运行时用官方同款解析式 `createRequire(baseUrl).resolve('@deepseek-ai/dsh-agent-preset/package.json')` 读取用户已安装 DSH 自带的技能目录，本仓库没有复制这些技能文件。
- 依据 MIT 许可证的署名要求，以下附上上游版权声明与完整许可文本：

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

如果计划再分发本仓库或将其用于商业场景，请按所用 DSH 版本的随附许可自行完成合规复核；本仓库作者不对上游条款作额外担保。

## 第三方服务名称

- `dsh-llm-auto` 的默认回退链与可选配置中出现的 Command Code、OpenCode Go、DeepSeek 等名称、接口地址与模型标识仅用于说明互操作方式，相关商标与服务条款归各自权利人所有。
- 仓库不包含任何第三方服务的凭据；使用者需要自行申请并遵守对应服务条款。

## 测试占位数据

- `packages/dsh-llm-auto/test` 中形如 `sk-TEST-ONLY-...` 的字符串只是测试用占位常量，不是可用凭据。第三方接口的示例报错报文已改为合成文本。
- 测试里的名称、路径、UUID 与 ID 均为合成夹具或由合成夹具按算法派生的测试向量，不来自任何真实账号或会话。
