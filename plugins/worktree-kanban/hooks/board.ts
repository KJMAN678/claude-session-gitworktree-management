import type { Board, Pr, SessionInfo, Worktree } from '../types'

export type Column = 'todo' | 'start' | 'work' | 'finish' | 'commit' | 'merged'
export const COLUMNS: { id: Column; name: string }[] = [
  { id: 'todo', name: 'バックログ' },
  { id: 'start', name: '作業開始' },
  { id: 'work', name: '作業中' },
  { id: 'finish', name: '作業完了' },
  { id: 'commit', name: 'コミット済' },
  { id: 'merged', name: 'マージ済' },
]
export const UNGROUPED = '__none'

/** `git worktree list --porcelain` → path and branch of each worktree; the first is the main one. */
export function parseWorktrees(out: string): { path: string; branch: string }[] {
  return out
    .split(/\n\s*\n/)
    .map(block => {
      const lines = block.split('\n')
      const path = lines.find(l => l.startsWith('worktree '))?.slice(9) ?? ''
      const ref = lines.find(l => l.startsWith('branch '))?.slice(7) ?? ''
      const branch = ref.replace(/^refs\/heads\//, '') || '(detached)'
      return { path, branch }
    })
    .filter(w => w.path !== '')
}

/** `git rev-list --left-right --count base...HEAD` → "behind<TAB>ahead". */
export function parseAheadBehind(out: string): { ahead: number; behind: number } {
  const [behind, ahead] = out.trim().split(/\s+/).map(Number)
  return { ahead: ahead || 0, behind: behind || 0 }
}

/** `git diff --shortstat` → files, insertions, deletions. */
export function parseShortstat(out: string): { files: number; added: number; deleted: number } {
  const n = (re: RegExp) => Number(out.match(re)?.[1] ?? 0)
  return { files: n(/(\d+) files? changed/), added: n(/(\d+) insertions?/), deleted: n(/(\d+) deletions?/) }
}

/** The session whose cwd is inside the worktree with the longest matching path. */
export function worktreeOf(cwd: string, worktrees: readonly Worktree[]): Worktree | undefined {
  return worktrees
    .filter(w => cwd === w.path || cwd.startsWith(w.path + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0]
}

/**
 * 作業開始 → 作業中 (a turn runs) → 作業完了 (turn ended, changes not committed)
 * → コミット済 (committed, not in base) → マージ済 (in base).
 *
 * `committed`: the board has seen this branch ahead of base at some point, so
 * "ahead 0, clean" afterwards means merged, not just started.
 */
export function columnOf(w: Worktree, sessions: readonly SessionInfo[], pr: Pr | undefined, committed = false): Column {
  const running = sessions.some(s => s.state === 'running')
  if (pr?.state === 'MERGED') return 'merged'
  if (!running && w.ahead === 0 && w.dirty === 0 && committed) return 'merged'
  if (running) return 'work'
  if (w.dirty > 0) return 'finish'
  if (w.ahead > 0) return 'commit'
  // ponytail: a session that ended a turn without touching files also reads as 作業完了; no session info (mod not loaded there) reads as 作業開始
  return sessions.length > 0 ? 'finish' : 'start'
}

export function sessionsIn(board: Board, w: Worktree): SessionInfo[] {
  return board.sessions.filter(s => worktreeOf(s.cwd, board.worktrees)?.path === w.path)
}

export function progressOf(sessions: readonly SessionInfo[]): { done: number; total: number; current?: string } {
  const todos = sessions.find(s => s.todos.length > 0)?.todos ?? []
  return {
    done: todos.filter(t => t.status === 'completed').length,
    total: todos.length,
    current: todos.find(t => t.status === 'in_progress')?.text,
  }
}

export function firstLine(text: string, max = 100): string {
  const line = text.split('\n').map(l => l.trim()).find(l => l !== '') ?? ''
  return line.length > max ? line.slice(0, max) + '…' : line
}

/** `osascript` output of the file dialog: one POSIX path per line. */
export function parsePicked(out: string): string[] {
  return [...new Set(out.split('\n').map(l => l.trim()).filter(l => l.startsWith('/')))]
}

/** Where each picked file is copied inside the worktree: `<dir>/<n>-<name>`, so equal names do not collide. */
export function attachmentTargets(dir: string, files: readonly string[]): string[] {
  return files.map((f, i) => `${dir}/${i + 1}-${f.split('/').pop()}`)
}

/** The prompt a session starts from: the typed text, then the files it should read first. */
export function withAttachments(prompt: string, files: readonly string[] = []): string {
  if (files.length === 0) return prompt
  return `${prompt}\n\n添付ファイル（最初に Read ツールで読み、コンテキストにしてください）:\n${files.map(f => `- ${f}`).join('\n')}`
}
