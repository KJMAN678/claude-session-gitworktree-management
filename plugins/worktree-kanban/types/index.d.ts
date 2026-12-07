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
export type BacklogItem = {
  id: string
  group: string
  prompt: string
  /** Absolute paths picked with the file dialog; copied into the worktree when it starts, and the session reads the copies first. */
  files?: string[]
  createdAt: number
}

/** Manual labels for one repository, kept in $.store under `labels:<main worktree path>`. */
export type Labels = {
  groups: Group[]
  /** The name the user gave the built-in 未分類 lane, if any. */
  ungroupedName?: string
  /** branch -> group id */
  groupOf: Record<string, string>
  backlog: BacklogItem[]
  /** branch -> the prompt it was started from, its attachment list included */
  prompts: Record<string, string>
  /** Branches seen ahead of base at least once: clean and level with base afterwards means merged. */
  committed: Record<string, true>
  /** branch -> the desktop session this mod asked the app to start for it */
  runs: Record<string, Run>
}

/** A desktop-app session this mod asked to start in a worktree. */
export type Run = {
  state: 'started' | 'failed'
  /** The app's id of the session it started (`local_…`), when its answer carried one. */
  sessionId?: string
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
  /** group id -> the prompt being typed in that lane */
  drafts?: Record<string, string>
  /** group id -> absolute paths picked with the file dialog, not yet added */
  picked?: Record<string, string[]>
  /** branch whose worktree is waiting for the second press of 削除 */
  confirmRemove?: string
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
