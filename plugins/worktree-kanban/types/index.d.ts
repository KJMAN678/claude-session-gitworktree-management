export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export type Todo = { id: string; text: string; status: TodoStatus }

/** One Claude session that has this mod loaded, as it publishes itself in $.store. */
export type SessionInfo = {
  id: string
  cwd: string
  model: string
  /** running: a turn is in progress. waiting: the turn ended, the session waits for the person. */
  state: 'running' | 'waiting'
  /** First line of the last assistant message. */
  last: string
  todos: Todo[]
  updatedAt: number
}

export type Worktree = {
  path: string
  branch: string
  isMain: boolean
  ahead: number
  behind: number
  added: number
  deleted: number
  files: number
  dirty: number
}

export type Pr = { number: number; state: 'OPEN' | 'MERGED' | 'CLOSED' }

export type Group = { id: string; name: string }
export type BacklogItem = { id: string; group: string; prompt: string; createdAt: number }

/** Manual labels for one repository, kept in $.store under `labels:<main worktree path>`. */
export type Labels = {
  groups: Group[]
  /** branch -> group id */
  groupOf: Record<string, string>
  backlog: BacklogItem[]
  /** branch -> the prompt it was started from */
  prompts: Record<string, string>
  /** branch -> the desktop session this mod asked the app to start for it */
  runs: Record<string, Run>
}

/** A desktop-app session this mod asked to start in a worktree. */
export type Run = {
  state: 'started' | 'failed'
  /** What the app answered, or why it failed. */
  last: string
  startedAt: number
}

export type Board = {
  main: string
  base: string
  worktrees: Worktree[]
  sessions: SessionInfo[]
  prs: Record<string, Pr>
  labels: Labels
  error?: string
  refreshedAt: number
}

export type UiState = {
  /** worktree branch or backlog id */
  selected?: string
  collapsed: Record<string, boolean>
  notice?: string
}

declare module 'claude-code' {
  interface PluginState {
    'worktree-kanban': {
      board: Shaped<Board | null>
      ui: Shaped<UiState>
    }
  }
}
