/**
 * 套件清单：安装器、校验器与测试脚本共用的唯一事实来源。
 * bundle=true 的包会追加到 profile 的 dsh.profile.bundles；
 * bundle=false 的包只作为依赖安装，由协调者预设按包名挂载或引用。
 */
export const PACKAGES = Object.freeze([
  { name: 'dsh-agent-preset-coordinator', role: '协调者 / executor / cordis-ptc-sub 预设与协调者专用 subagent 工具', bundle: true },
  { name: 'dsh-llm-auto', role: 'auto 与 auto-fast 多路由回退模型（宿主 + 设置面板客户端）', bundle: true },
  { name: 'dsh-client-ui-mailbox-page', role: '信箱页（宿主半身 + Web 客户端）', bundle: true },
  { name: 'dsh-client-ui-taskboard-page', role: '任务看板 Web 页面', bundle: true },
  { name: 'dsh-host-goal-subagent-gate', role: '子代理在飞时压住 goal 自动续轮', bundle: true },
  { name: 'dsh-host-agent-preset-hide', role: '从人工预设花名册隐藏内部子代理预设', bundle: true },
  { name: 'dsh-host-taskboard', role: '任务看板宿主工具与投影，只由协调者预设挂载', bundle: false },
  { name: 'dsh-host-ptc-lazy', role: 'PTC 工具签名按需注入（预设行引用的运行库）', bundle: false },
].map(Object.freeze));

/** 应加入 profile dsh.profile.bundles 的包名（按追加顺序）。 */
export const PROFILE_BUNDLES = Object.freeze(PACKAGES.filter((item) => item.bundle).map((item) => item.name));

/** 只装依赖、不加入全局 bundles 的包名。 */
export const DEPENDENCY_ONLY = Object.freeze(PACKAGES.filter((item) => !item.bundle).map((item) => item.name));

/** 套件包版本（包清单里的版本或根说明变更时同步）。 */
export const SUITE_VERSION = '0.1.0';
