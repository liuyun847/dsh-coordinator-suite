/**
 * coordinator 预设专用的 subagent 工具（同名替换宿主内置 @deepseek-ai/dsh-tool-subagent）。
 *
 * 为什么要在 profile 侧替换：宿主 built-in 的 tool-subagent 参数表写死、SubagentStartRequest
 * 也没有 metadata 位；不改应用包的前提下，只有在协调者预设里用独立实现注册同名工具 subagent，
 * 才能多出结构化字段 taskId(必填;哨兵 none 表示无关联)与 mailboxThreadId(可选)。executor 与 cordis-ptc-sub 两个子代理预设仍用宿主的
 * tool-subagent（递归委派），本文件只由 coordinator.patch.yml 的 tool-subagent 行挂载。
 *
 * 关联字段如何传下去：宿主可持久、listDescendants 能读到的子代理元数据只有 label（父会话
 * subagent/catalog 事件的 label = subagent 工具的 description）。编码函数在
 * dsh-host-taskboard/lib/subagent-task-link.js：`[taskId=<id>] [mailbox=<id>] <description>`，
 * 只有实际关联的字段才编进去：taskId 为真实 id 时带 taskId 标记，mailboxThreadId 给了才带 mailbox 标记。
 * taskId=none 表示无任务关联(不写 taskId 标记)；taskId=none 且没有 mailboxThreadId 时 label 与内置工具完全一样。
 *
 * 与内置工具保持一致的参数/行为：provider=spawn、toolName=subagent、agentPreset 默认 executor、
 * allowedAgentPresets 白名单（executor / cordis-ptc-sub）、maxDepth=8、name、prompt；
 * 返回 { kind: 'activation', name }；provider 未就绪时等 provider-added 再挂。
 * 不启用 modelSelection / modelDiscovery（协调者预设的行也没启用）。
 */

import { subagentLabelForLinks } from '../../dsh-host-taskboard/lib/subagent-task-link.js'

export const name = 'coordinator-subagent-tool'
export const inject = ['tools', 'subagents']

const DEFAULT_PROVIDER = 'spawn'
const DEFAULT_TOOL_NAME = 'subagent'

/**
 * 归一化并校验预设里的 config（字段与宿主 tool-subagent 的配置形状对齐，只取本工具用到的）。
 * @param {object} [config] coordinator.patch.yml 里本行 config。
 * @returns {{provider: string, toolName: string, agentPreset: string|undefined, allowedAgentPresets: string[]|undefined, maxDepth: number|'provider-managed'|undefined}} 归一化配置。
 * @throws {Error} 白名单不是非空字符串数组、有重复、或默认预设不在白名单里。
 */
export function normalizeCoordinatorSubagentConfig(config = {}) {
  const provider = typeof config?.provider === 'string' && config.provider.length > 0 ? config.provider : DEFAULT_PROVIDER
  const toolName = typeof config?.toolName === 'string' && config.toolName.length > 0 ? config.toolName : DEFAULT_TOOL_NAME
  const agentPreset = config?.agentPreset
  if (agentPreset !== undefined && (typeof agentPreset !== 'string' || agentPreset.length === 0)) {
    throw new Error('coordinator-subagent-tool: agentPreset must be a non-empty string')
  }
  const rawAllowed = config?.allowedAgentPresets
  let allowedAgentPresets
  if (rawAllowed !== undefined) {
    if (!Array.isArray(rawAllowed) || rawAllowed.length === 0 || rawAllowed.some((id) => typeof id !== 'string' || id.length === 0)) {
      throw new Error('coordinator-subagent-tool: allowedAgentPresets must be a non-empty array of preset ids')
    }
    if (new Set(rawAllowed).size !== rawAllowed.length) {
      throw new Error('coordinator-subagent-tool: allowedAgentPresets contains duplicate preset ids')
    }
    if (agentPreset !== undefined && !rawAllowed.includes(agentPreset)) {
      throw new Error('coordinator-subagent-tool: agentPreset must be included in allowedAgentPresets')
    }
    allowedAgentPresets = [...rawAllowed]
  }
  const maxDepth = config?.maxDepth
  return { provider, toolName, agentPreset, allowedAgentPresets, maxDepth }
}

/**
 * 校验模型给的 subagent 参数并解析出要传下去的值（纯函数，单测直接调）。
 * @param {unknown} rawArgs 模型给的参数对象。
 * @param {ReturnType<typeof normalizeCoordinatorSubagentConfig>} config 归一化配置。
 * @returns {{description: string, prompt: string, name: string|undefined, agentPreset: string|undefined, taskId: string|undefined, mailboxThreadId: string|undefined}} 解析后的值;调用方传 taskId=none 时返回的 taskId 为 undefined(无关联)。
 * @throws {Error} 缺必填(含 taskId)、类型不对、agent_preset 不在白名单、taskId 不是任务 id 形状或 none、或 mailboxThreadId 不是信箱串 id 形状。
 */
export function validateCoordinatorSubagentArgs(rawArgs, config) {
  if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw new Error('subagent 参数必须是对象')
  }
  const args = rawArgs
  if (typeof args.description !== 'string') throw new Error('subagent 需要字符串 description（一句话说明派什么活）')
  if (typeof args.prompt !== 'string') throw new Error('subagent 需要字符串 prompt（自包含的完整任务说明）')
  if (args.name !== undefined && typeof args.name !== 'string') throw new Error('subagent 的 name 必须是字符串')
  let agentPreset = config.agentPreset
  if (args.agent_preset !== undefined) {
    if (typeof args.agent_preset !== 'string' || !Array.isArray(config.allowedAgentPresets) || !config.allowedAgentPresets.includes(args.agent_preset)) {
      const choices = Array.isArray(config.allowedAgentPresets) ? config.allowedAgentPresets.join(', ') : '(未开放)'
      throw new Error('agent_preset 必须是以下之一: ' + choices)
    }
    agentPreset = args.agent_preset
  }
  let taskId
  if (args.taskId === undefined) {
    throw new Error('subagent 需要 taskId（任务板任务 id 形如 t-3-4821；不对应任何任务就写 none）')
  }
  if (typeof args.taskId !== 'string') {
    throw new Error('taskId 必须是任务板任务 id 字符串（形如 t-3-4821）或 none（不对应任何任务）；必填')
  }
  const rawTaskId = args.taskId.trim()
  if (rawTaskId.length === 0) throw new Error('taskId 不能为空；不对应任何任务就写 none')
  if (rawTaskId !== 'none') {
    if (!/^t-[A-Za-z0-9_-]+$/u.test(rawTaskId)) {
      throw new Error('taskId 必须是任务板的任务 id（形如 t-3-4821，不是子任务 id）或 none（不对应任何任务）')
    }
    taskId = rawTaskId
  }
  let mailboxThreadId
  if (args.mailboxThreadId !== undefined) {
    if (typeof args.mailboxThreadId !== 'string') throw new Error('mailboxThreadId 必须是信箱串 id 字符串（形如 m-1-7829）；不关联信箱串就省略')
    mailboxThreadId = args.mailboxThreadId.trim()
    if (mailboxThreadId.length === 0) throw new Error('mailboxThreadId 不能为空；不关联信箱串就省略该字段')
    if (!/^m-[A-Za-z0-9_-]+$/u.test(mailboxThreadId)) {
      throw new Error('mailboxThreadId 必须形如 m-1-7829（信箱的串 id，不是消息 id）；不关联信箱串就省略该字段')
    }
  }
  return { description: args.description, prompt: args.prompt, name: args.name, agentPreset, taskId, mailboxThreadId }
}

/**
 * 组装注册给 ctx.tools 的工具定义（裸 JSON Schema，与内置 defineTool 产出的形状一致）。
 * @param {object} ctx cordis 上下文（需要 ctx.tools / ctx.subagents）。
 * @param {ReturnType<typeof normalizeCoordinatorSubagentConfig>} config 归一化配置。
 * @param {{continuable?: boolean, inheritsParentContext?: boolean}} provider 当前 spawn provider 的能力描述。
 * @returns {object} ToolDefinition。
 */
export function createCoordinatorSubagentDefinition(ctx, config, provider = {}) {
  const continuable = provider.continuable === true
  const choices = config.allowedAgentPresets
  const presetDescription = 'Agent preset for this child. '
    + (config.agentPreset === undefined
      ? 'Omit to inherit the parent agent\'s current preset.'
      : 'Omit to use ' + config.agentPreset + '.')
  const parameters = {
    type: 'object',
    properties: {
      description: {
        type: 'string',
        description: 'A short (3-5 word) description of the delegated task, for display. Use the language of the user\'s current request.',
      },
      name: {
        type: 'string',
        description: 'Optional short name for the subagent, unique among the subagents you create: lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.',
      },
      prompt: {
        type: 'string',
        description: 'The complete, self-contained task for the subagent. It does not share this conversation\'s context, so include everything it needs.',
      },
      ...(choices === undefined ? {} : {
        agent_preset: { type: 'string', enum: [...choices], description: presetDescription },
      }),
      taskId: {
        type: 'string',
        description: 'Required. Taskboard task id this delegation is for (the taskId returned by taskboard_upsert / taskboard_list, e.g. t-3-4821; NOT a subtask id). Pass it whenever the subagent works on a taskboard task that is still doing: that task\'s review reminder waits until every subagent tagged with its taskId has stopped. If the work is exploratory or is main-session user input not tied to any taskboard task, pass the literal string "none" (no taskId tag is written, so no task is held back).',
      },
      mailboxThreadId: {
        type: 'string',
        description: 'Optional mailbox thread id this delegation is answering (the threadId returned by mailbox_list / mailbox_read, e.g. m-1-7829; NOT a message id). Pass it whenever the subagent works on an unreplied mailbox thread: that thread reminder waits until every subagent tagged with its mailboxThreadId has stopped. Omit for exploratory work or work not tied to a mailbox thread.',
      },
    },
    required: ['description', 'prompt', 'taskId'],
  }
  const description = 'Delegate a self-contained task to a subagent (a separate agent that works in its own context) '
    + 'to offload focused, independent work — research, a scoped implementation, an analysis — so it does not consume '
    + 'this conversation\'s context. The subagent returns its result, not its intermediate steps. '
    + 'This tool starts an independently managed subagent and immediately returns its name. If you are still online '
    + 'when it finishes, the runtime automatically delivers its completion notice. The notice includes the final answer '
    + 'unless the child sent you a message just before finishing. '
    + (continuable
      ? 'Use `send_message` to steer it while running or continue its conversation after it finishes.'
      : 'This backend does not accept follow-up messages.')
    + ' Always pass taskId: the taskboard task id when the subagent works for a task that is still doing, or "none" when the work is exploratory or main-session input not tied to any taskboard task. When it is answering a mailbox thread, also pass that thread\'s mailboxThreadId. The matching review reminder waits for this subagent.'
  const definition = {
    name: config.toolName,
    description,
    parameters,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', const: 'activation' },
          name: { type: 'string' },
        },
        required: ['kind', 'name'],
      },
      /**
       * @param {object} _args 本次参数（未用到）。
       * @param {{kind: string, name: string}} value execute 的返回值。
       * @returns {Array<{type: string, text: string}>} 模型可读的结果文本（与内置工具一致）。
       */
      render(_args, value) {
        return [{ type: 'text', text: 'started subagent ' + value.name }]
      },
      /** @param {object} _args 本次参数；@param {{kind: string, name: string}} value 返回值；@returns {object} 呈现元数据（与内置工具一致）。 */
      presentationMeta(_args, value) {
        return { kind: value.kind, name: value.name }
      },
    },
    host: 'independent',
    guidance: {
      section: 'tool:subagent',
      order: 'TOOL_SUBAGENT',
      retirement: 'The subagent delegation tools are no longer available. Their instructions no longer apply.',
      text: (available) => 'Start independent delegations with ' + available.map((toolName) => '`' + toolName + '`').join(' or ')
        + ' together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is '
        + ctx.subagents.maxActiveSubagents + '. When only waiting for their results remains, end your turn instead of sleeping or polling; '
        + 'the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\n'
        + 'Bash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.',
    },
    isConcurrencySafe(rawArgs) {
      try {
        validateCoordinatorSubagentArgs(rawArgs, config)
        return true
      } catch {
        return false
      }
    },
    /**
     * @param {unknown} rawArgs 模型给的参数。
     * @param {{agent?: object, signal?: AbortSignal}} exec 执行上下文。
     * @returns {Promise<{kind: 'activation', name: string}>} 与内置工具同形的回执。
     * @throws {Error} 参数非法、没有调用方 Agent、provider 不在，或 startActivation 失败。
     */
    async execute(rawArgs, exec) {
      const args = validateCoordinatorSubagentArgs(rawArgs, config)
      const parent = exec?.agent
      if (parent === undefined || parent === null) {
        throw new Error('subagent tool requires a calling agent (exec.agent was undefined)')
      }
      const current = ctx.subagents.getProvider(config.provider)
      if (current === undefined) {
        throw new Error('subagent provider "' + config.provider + '" is not registered')
      }
      const maxDepth = typeof ctx.subagents.resolveMaxDepth === 'function'
        ? ctx.subagents.resolveMaxDepth(config.maxDepth)
        : config.maxDepth
      const started = await ctx.subagents.startActivation({
        provider: config.provider,
        label: subagentLabelForLinks(args.description, { taskId: args.taskId, mailboxThreadId: args.mailboxThreadId }),
        ...(args.name === undefined ? {} : { name: args.name }),
        prompt: [{ type: 'text', text: args.prompt }],
        parent,
        ...(args.agentPreset === undefined ? {} : { agentPreset: args.agentPreset }),
        ...(maxDepth === undefined ? {} : { maxDepth }),
        signal: exec.signal,
        delivery: 'parent',
      })
      return { kind: 'activation', name: started.name }
    },
  }
  return definition
}

/**
 * Cordis 插件入口：只在 coordinator 预设里把同名 subagent 工具注册进本预设的作用域。
 * @param {object} ctx Cordis 上下文。
 * @param {object} [rawConfig] 预设行 config（provider / toolName / agentPreset / allowedAgentPresets / maxDepth）。
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const config = normalizeCoordinatorSubagentConfig(rawConfig)
  let mounted
  const mount = (provider) => {
    if (config.agentPreset !== undefined && (provider?.capabilities?.agentPreset !== true || provider?.inheritsParentContext === true)) {
      throw new Error('coordinator-subagent-tool: provider "' + config.provider + '" does not support independent agent preset selection')
    }
    const definition = createCoordinatorSubagentDefinition(ctx, config, provider)
    const disposeTool = ctx.effect(() => ctx.tools.register(definition))
    mounted = { disposeTool }
  }
  ctx.on('subagent/provider-added', (provider) => {
    if (provider?.name === config.provider && mounted === undefined) mount(provider)
  })
  ctx.on('subagent/provider-removed', (providerName) => {
    if (providerName !== config.provider || mounted === undefined) return
    mounted.disposeTool()
    mounted = undefined
  })
  const present = ctx.subagents.getProvider(config.provider)
  if (present !== undefined) mount(present)
  else ctx.logger?.info?.('coordinator-subagent-tool: subagent provider "' + config.provider + '" not registered yet; "' + config.toolName + '" will register when it appears')
}
