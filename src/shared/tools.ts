/** Texto curto para o cabeçalho de um card de ferramenta. */
export function toolTitle(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, any>
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return String(i.command ?? '')
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return String(i.file_path ?? i.notebook_path ?? '')
    case 'Glob':
      return String(i.pattern ?? '')
    case 'Grep':
      return `${i.pattern ?? ''}${i.path ? `  em ${i.path}` : ''}`
    case 'WebFetch':
      return String(i.url ?? '')
    case 'WebSearch':
      return String(i.query ?? '')
    case 'Agent':
    case 'Task':
      return String(i.description ?? i.subagent_type ?? 'Subagente')
    case 'TodoWrite':
      return 'Lista de tarefas'
    case 'Workflow': {
      // o roteiro do Ultracode começa com "export const meta = { name, description, ... }"
      const s = String(i.script ?? '')
      const desc = /\bdescription:\s*['"`]([^'"`]+)/.exec(s)?.[1]
      const nm = /\bname:\s*['"`]([^'"`]+)/.exec(s)?.[1]
      return String(desc ?? nm ?? i.name ?? i.description ?? 'Workflow')
    }
    case 'ExitPlanMode':
      return 'Plano pronto para aprovação'
  }
  if (name === 'mcp__gpt__gpt_agent' || name === 'mcp__gpt__gpt_agent_edit') return String(i.description ?? String(i.prompt ?? '').slice(0, 80))
  if (name.startsWith('mcp__')) {
    const [, server, tool] = name.split('__')
    return `${server}.${tool}`
  }
  const firstString = Object.values(i).find((v) => typeof v === 'string')
  return typeof firstString === 'string' ? firstString.slice(0, 120) : ''
}

/** Nome amigável da ferramenta. */
export function toolLabel(name: string): string {
  if (name === 'mcp__gpt__gpt_agent') return 'Subagente GPT'
  if (name === 'mcp__gpt__gpt_agent_edit') return 'Subagente GPT (edição)'
  if (name === 'mcp__gpt__gpt_accounts') return 'Contas GPT'
  if (name === 'Agent' || name === 'Task') return 'Subagente Claude'
  if (name === 'Workflow') return 'Workflow · Ultracode'
  if (name.startsWith('mcp__')) return 'MCP'
  return name
}

export function isClaudeSubagentTool(name: string): boolean {
  return name === 'Agent' || name === 'Task'
}
