import { expect, test } from 'claude-code/testing'

import type { Worktree } from '../types'
import { columnOf, parseAheadBehind, parseShortstat, parseWorktrees, progressOf, worktreeOf } from '../hooks/board'

const wt = (path: string, over: Partial<Worktree> = {}): Worktree => ({
  path, branch: path, isMain: false, ahead: 0, behind: 0, added: 0, deleted: 0, files: 0, dirty: 0, ...over,
})

test('parses git output', async () => {
  const out = 'worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /repo/.claude/worktrees/x\nHEAD def\nbranch refs/heads/feat/x\n\nworktree /tmp/d\nHEAD 123\ndetached\n'
  expect(parseWorktrees(out)).toEqual([
    { path: '/repo', branch: 'main' },
    { path: '/repo/.claude/worktrees/x', branch: 'feat/x' },
    { path: '/tmp/d', branch: '(detached)' },
  ])
  expect(parseAheadBehind('1\t4\n')).toEqual({ ahead: 4, behind: 1 })
  expect(parseShortstat(' 3 files changed, 10 insertions(+), 2 deletions(-)\n')).toEqual({ files: 3, added: 10, deleted: 2 })
  expect(parseShortstat(' 1 file changed, 1 insertion(+)\n')).toEqual({ files: 1, added: 1, deleted: 0 })
  expect(parseShortstat('')).toEqual({ files: 0, added: 0, deleted: 0 })
})

test('a session belongs to the deepest worktree holding its cwd', async () => {
  const list = [wt('/repo'), wt('/repo/.claude/worktrees/x'), wt('/repo/.claude/worktrees/xy')]
  expect(worktreeOf('/repo/.claude/worktrees/x/src', list)?.path).toBe('/repo/.claude/worktrees/x')
  expect(worktreeOf('/repo/.claude/worktrees/xy', list)?.path).toBe('/repo/.claude/worktrees/xy')
  expect(worktreeOf('/repo/src', list)?.path).toBe('/repo')
  expect(worktreeOf('/elsewhere', list)).toBeUndefined()
})

test('column: PR state first, then work, else done', async () => {
  const s = { id: 's', cwd: '/w', model: 'Opus', state: 'running' as const, last: '', todos: [], updatedAt: 0 }
  expect(columnOf(wt('/w', { ahead: 2 }), [], { number: 1, state: 'OPEN' })).toBe('review')
  expect(columnOf(wt('/w'), [], { number: 1, state: 'MERGED' })).toBe('done')
  expect(columnOf(wt('/w'), [s], undefined)).toBe('work')
  expect(columnOf(wt('/w', { dirty: 1 }), [], undefined)).toBe('work')
  expect(columnOf(wt('/w'), [], undefined)).toBe('done')
})

test('progress counts completed todos', async () => {
  const todos = [
    { id: '1', text: 'a', status: 'completed' as const },
    { id: '2', text: 'b', status: 'in_progress' as const },
    { id: '3', text: 'c', status: 'pending' as const },
  ]
  const s = { id: 's', cwd: '/w', model: 'Opus', state: 'running' as const, last: '', todos, updatedAt: 0 }
  expect(progressOf([s])).toEqual({ done: 1, total: 3, current: 'b' })
  expect(progressOf([])).toEqual({ done: 0, total: 0, current: undefined })
})
