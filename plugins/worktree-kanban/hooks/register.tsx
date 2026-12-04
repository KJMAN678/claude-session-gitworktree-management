import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Labels, Pr, Run, SessionInfo, Todo, Worktree } from '../types'
import {
  COLUMNS,
  UNGROUPED,
  columnOf,
  firstLine,
  parseAheadBehind,
  parseShortstat,
  parseWorktrees,
  progressOf,
  sessionsIn,
} from './board'

type $ = EngineInterface

const PANE = 'worktree-kanban'
const TITLE = 'Worktree カンバン'
const REFRESH_MS = 15_000
const SESSION_TTL_MS = 24 * 60 * 60 * 1000

const board = atom({ plugin: 'worktree-kanban', key: 'board' } as const, null, { shape: 'board-3' })
const ui = atom({ plugin: 'worktree-kanban', key: 'ui' } as const, { collapsed: {} }, { shape: 'ui-1' })

const EMPTY_LABELS: Labels = { groups: [], groupOf: {}, backlog: [], prompts: {}, runs: {} }

// ---------- git ----------

async function git($: $, cwd: string, args: string[]): Promise<string> {
  const r = await $.process.run(['git', '-C', cwd, ...args])
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} failed`)
  return r.stdout
}

async function readWorktree($: $, path: string, branch: string, base: string, isMain: boolean): Promise<Worktree> {
  const w: Worktree = { path, branch, isMain, ahead: 0, behind: 0, added: 0, deleted: 0, files: 0, dirty: 0 }
  if (isMain) return w
  const [counts, stat, status] = await Promise.all([
    git($, path, ['rev-list', '--left-right', '--count', `${base}...HEAD`]).catch(() => ''),
    git($, path, ['diff', '--shortstat', `${base}...HEAD`]).catch(() => ''),
    git($, path, ['status', '--porcelain']).catch(() => ''),
  ])
  return { ...w, ...parseAheadBehind(counts), ...parseShortstat(stat), dirty: status.split('\n').filter(Boolean).length }
}

async function readPrs($: $, main: string): Promise<Record<string, Pr>> {
  try {
    const r = await $.process.run(
      ['gh', 'pr', 'list', '--state', 'all', '--limit', '100', '--json', 'number,headRefName,state'],
      { cwd: main },
    )
    if (r.exitCode !== 0) return {}
    const list = JSON.parse(r.stdout) as { number: number; headRefName: string; state: Pr['state'] }[]
    const prs: Record<string, Pr> = {}
    // gh lists newest first: keep the newest PR per branch
    for (const p of list) prs[p.headRefName] ??= { number: p.number, state: p.state }
    return prs
  } catch {
    return {} // no gh, no remote: the review column stays empty
  }
}

// ---------- store ----------

const labelsKey = (main: string) => `labels:${main}`

async function readLabels($: $, main: string): Promise<Labels> {
  return { ...EMPTY_LABELS, ...((await $.store.get(labelsKey(main))) as Partial<Labels> | undefined) }
}

async function readSessions($: $): Promise<SessionInfo[]> {
  const keys = (await $.store.keys()).filter(k => k.startsWith('session:'))
  const all = await Promise.all(keys.map(k => $.store.get(k) as Promise<SessionInfo | undefined>))
  const now = Date.now()
  return all.filter((s): s is SessionInfo => !!s && now - s.updatedAt < SESSION_TTL_MS)
}

async function patchSelf($: $, fn: (s: SessionInfo) => SessionInfo): Promise<void> {
  const id = await $.session.id()
  const key = `session:${id}`
  const cur = ((await $.store.get(key)) as SessionInfo | undefined) ?? {
    id,
    cwd: await $.session.cwd(),
    model: await $.session.model(),
    state: 'waiting',
    last: '',
    todos: [],
    updatedAt: 0,
  }
  await $.store.set(key, { ...fn(cur), updatedAt: Date.now() })
}

const setTodos = ($: $, fn: (t: Todo[]) => Todo[]) => patchSelf($, s => ({ ...s, todos: fn(s.todos) }))

// ---------- board ----------

let refreshing = false
let lastRender = 0
let lastTry = 0

async function refresh($: $): Promise<void> {
  if (refreshing) return
  refreshing = true
  lastTry = Date.now()
  try {
    const listed = parseWorktrees(await git($, await $.session.root(), ['worktree', 'list', '--porcelain']))
    const main = listed[0]?.path ?? (await $.session.root())
    const base = listed[0]?.branch ?? 'main'
    const [worktrees, sessions, prs, labels] = await Promise.all([
      Promise.all(listed.map((w, i) => readWorktree($, w.path, w.branch, base, i === 0))),
      readSessions($),
      readPrs($, main),
      readLabels($, main),
    ])
    await update($, board, () => ({ main, base, worktrees, sessions, prs, labels, refreshedAt: Date.now() }))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await update($, board, b => (b ? { ...b, error } : null))
    await update($, ui, u => ({ ...u, notice: `読み込めませんでした: ${error}` }))
  } finally {
    refreshing = false
  }
}

async function editLabels($: $, fn: (l: Labels) => Labels): Promise<void> {
  const b = await read($, board)
  if (!b) return
  await $.store.set(labelsKey(b.main), fn(await readLabels($, b.main)))
  await refresh($)
}

const notice = ($: $, text: string | undefined) => update($, ui, u => ({ ...u, notice: text }))
const shortId = () => Date.now().toString(36)
/** Single-quote for a POSIX shell, so a pasted command runs nothing inside the prompt. */
const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

type PlanInput = { items?: { content: string; status: Todo['status'] }[]; done?: number[]; start?: number; advance?: boolean }

/** The desktop app's task list tool: items replaces, done/start are 1-based, advance moves to the next pending. */
function applyPlan(todos: Todo[], p: PlanInput): Todo[] {
  let t = p.items ? p.items.map((x, i) => ({ id: String(i + 1), text: x.content, status: x.status })) : [...todos]
  if (p.advance) {
    const cur = t.findIndex(x => x.status === 'in_progress')
    const nxt = t.findIndex((x, i) => i > cur && x.status === 'pending')
    t = t.map((x, i) => (i === cur ? { ...x, status: 'completed' } : i === nxt ? { ...x, status: 'in_progress' } : x))
  }
  for (const n of p.done ?? []) t = t.map((x, i) => (i === n - 1 ? { ...x, status: 'completed' } : x))
  if (p.start !== undefined) t = t.map((x, i) => (i === p.start! - 1 ? { ...x, status: 'in_progress' } : x))
  return t
}

async function startBacklog($: $, id: string): Promise<void> {
  const b = await read($, board)
  const item = b?.labels.backlog.find(x => x.id === id)
  if (!b || !item) return
  const branch = `kanban/${item.id}`
  const path = `${b.main}/.claude/worktrees/kanban-${item.id}`
  const r = await $.process.run(['git', '-C', b.main, 'worktree', 'add', '-b', branch, path, b.base])
  if (r.exitCode !== 0) {
    await notice($, `worktree を作れませんでした: ${r.stderr.trim()}`)
    return
  }
  await editLabels($, l => ({
    ...l,
    backlog: l.backlog.filter(x => x.id !== id),
    groupOf: { ...l.groupOf, [branch]: item.group },
    prompts: { ...l.prompts, [branch]: item.prompt },
  }))
  await update($, ui, u => ({ ...u, selected: branch, notice: `worktree を作りました: ${path}` }))
  await startSession($, b.main, branch, path, item.prompt)
}

async function setRun($: $, main: string, branch: string, fn: (r: Run | undefined) => Run): Promise<void> {
  // ponytail: read-modify-write without a version check; a concurrent label edit can lose one write
  const l = await readLabels($, main)
  await $.store.set(labelsKey(main), { ...l, runs: { ...l.runs, [branch]: fn(l.runs[branch]) } })
}

/**
 * Starts a Claude Code session of the desktop app in the worktree, with the
 * prompt as its brief: the app's own `start_session`, so it runs with the
 * app's sign-in and shows up in its sidebar like any session.
 */
async function startSession($: $, main: string, branch: string, path: string, prompt: string): Promise<void> {
  let run: Run
  try {
    const r = await $.mcp.call('ccd_session', 'start_session', {
      initiation: 'user_asked',
      context: 'fresh',
      title: firstLine(prompt, 56),
      prompt,
      background:
        `Worktree カンバンから開始した作業です。作業フォルダは git worktree \`${path}\`（ブランチ \`${branch}\`）で、` +
        'この中だけを変更してください。終わったら変更をこのブランチにコミットしてください。',
      cwd: path,
      use_worktree: false,
    })
    const text = r.content.map(c => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n')
    run = r.isError
      ? { state: 'failed', last: firstLine(text, 140) || '起動を断られました', startedAt: Date.now() }
      : { state: 'started', last: firstLine(text, 140), startedAt: Date.now() }
  } catch (e) {
    run = { state: 'failed', last: `起動できませんでした: ${e instanceof Error ? e.message : String(e)}`, startedAt: Date.now() }
  }
  await setRun($, main, branch, () => run)
  await refresh($)
}


// ---------- hooks ----------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'kanban', description: 'Worktree カンバンのパネルを開く' })
    await patchSelf($, s => ({ ...s, state: 'waiting' }))
    $.clock.every(REFRESH_MS, async () => {
      // poll only while the pane has been drawn recently
      if (Date.now() - lastRender < 4 * REFRESH_MS) await refresh($)
    })
    // open by itself only inside a git work tree; elsewhere /kanban opens it
    const inGit = await $.process.run(['git', 'rev-parse', '--is-inside-work-tree']).catch(() => undefined)
    if (inGit?.exitCode === 0) void $.ui.open({ id: PANE, title: TITLE })
    return started
  })

  on('command.run', { command: 'kanban' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE, focus: true })
    void refresh($)
    return { text: 'Worktree カンバンを開きました。' }
  })

  on('session.end', async ($, e, next) => {
    await $.store.delete(`session:${await $.session.id()}`)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const cwd = await $.session.cwd()
      await patchSelf($, s => ({ ...s, cwd, state: 'running' }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      const msgs = await $.session.messages({ last: 6 })
      const last = 'deny' in msgs ? '' : ([...msgs].reverse().find(m => m.role === 'assistant' && m.text.trim())?.text ?? '')
      const model = await $.session.model()
      await patchSelf($, s => ({ ...s, model, state: 'waiting', last: firstLine(last) || s.last }))
    }
    return done
  })

  // progress: the session's task list (TaskCreate / TaskUpdate) or TodoWrite
  on('classic.TaskCreated', async ($, e, next) => {
    await setTodos($, t => [...t.filter(x => x.id !== e.task_id), { id: e.task_id, text: e.task_subject, status: 'pending' }])
    return next(e)
  })
  on('classic.TaskCompleted', async ($, e, next) => {
    await setTodos($, t => t.map(x => (x.id === e.task_id ? { ...x, status: 'completed' } : x)))
    return next(e)
  })
  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    const { taskId, status, subject } = e
    await setTodos($, t =>
      status === 'deleted'
        ? t.filter(x => x.id !== taskId)
        : t.map(x => (x.id === taskId ? { ...x, status: status ?? x.status, text: subject ?? x.text } : x)),
    )
    return ran
  })
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    await setTodos($, () => e.todos.map((t, i) => ({ id: String(i), text: t.content, status: t.status })))
    return ran
  })

  on('tool.call', async ($, e, next) => {
    if (String(e.tool) !== 'mcp__ccd_turn__update_plan') return next(e)
    const ran = await next(e)
    await setTodos($, t => applyPlan(t, e as unknown as PlanInput))
    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select, Progress, Code } = $.ui.resolve(e)
    lastRender = Date.now()
    const b = await read($, board)
    const u = await read($, ui)
    // gate on the last attempt, not the last success, so a failing git does not loop
    if (Date.now() - lastTry > REFRESH_MS) void refresh($)
    if (!b) return <Text dimColor>{u.notice ?? '読み込み中…'}</Text>

    const select = (id: string) => update($, ui, x => ({ ...x, selected: x.selected === id ? undefined : id }))
    const toggle = (g: string) => update($, ui, x => ({ ...x, collapsed: { ...x.collapsed, [g]: !x.collapsed[g] } }))
    const groupOptions = [
      { value: UNGROUPED, label: '未分類' },
      ...b.labels.groups.map(g => ({ value: g.id, label: g.name })),
    ]

    const cards = b.worktrees
      .filter(w => !w.isMain)
      .map(w => {
        const ss = sessionsIn(b, w)
        const run = b.labels.runs[w.branch]
        const col = columnOf(w, ss, b.prs[w.branch], run?.state === 'started')
        return { w, ss, run, pr: b.prs[w.branch], col, group: b.labels.groupOf[w.branch] ?? UNGROUPED }
      })
    const running = cards.flatMap(c => c.ss).filter(s => s.state === 'running').length
    const waiting = cards.filter(c => c.ss.some(s => s.state === 'waiting')).length
    const lanes = [...b.labels.groups, { id: UNGROUPED, name: '未分類' }]

    const worktreeCard = (c: (typeof cards)[number]) => {
      const p = progressOf(c.ss)
      const isOpen = u.selected === c.w.branch
      const attn = c.ss.some(s => s.state === 'waiting')
      const runLabel = c.run && { started: 'セッション開始済み', failed: 'セッション開始に失敗' }[c.run.state]
      const state = c.ss.some(s => s.state === 'running') ? '実行中' : attn ? '入力待ち' : (runLabel ?? 'セッションなし')
      const prompt = b.labels.prompts[c.w.branch]
      return (
        <Box key={`card-${c.w.branch}`} flexDirection="column" paddingLeft={2}>
          <Button key={`sel-${c.w.branch}`} plain onPress={() => select(c.w.branch)}>
            {c.w.branch} <Text dimColor>[{state}] ↑{c.w.ahead} ↓{c.w.behind} +{c.w.added} −{c.w.deleted}{c.w.dirty ? ` 未コミット${c.w.dirty}` : ''}{c.pr ? ` PR#${c.pr.number}` : ''}</Text>
          </Button>
          {p.total > 0 && (
            <Progress label={`${c.w.branch} の進捗`} value={p.done} max={p.total} valueText={`${p.done}/${p.total}`} />
          )}
          {(p.current || c.ss[0]?.last) && <Text dimColor>{p.current ? `▶ ${p.current}` : c.ss[0]?.last}</Text>}
          {isOpen && (
            <Box flexDirection="column" paddingLeft={2}>
              <Text dimColor>{c.w.path}</Text>
              {prompt && <Text>プロンプト: {prompt}</Text>}
              {c.run && (
                <Text dimColor={c.run.state !== 'failed'}>
                  {runLabel}{c.run.last ? ` — ${c.run.last}` : ''}
                </Text>
              )}
              {c.ss.map(s => (
                <Text>
                  {s.model} · {s.state === 'running' ? '実行中' : '入力待ち'} — {s.last}
                </Text>
              ))}
              {c.ss.flatMap(s => s.todos).map(t => (
                <Text dimColor={t.status === 'completed'}>
                  {t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]'} {t.text}
                </Text>
              ))}
              <Select
                key={`grp-${c.w.branch}`}
                label="グループ"
                options={groupOptions}
                value={c.group}
                onSelect={v => editLabels($, l => ({ ...l, groupOf: { ...l.groupOf, [c.w.branch]: v } }))}
              />
              {c.ss.length === 0 && c.run?.state !== 'started' && (
                <Button
                  key={`session-${c.w.branch}`}
                  variant="primary"
                  onPress={() => startSession($, b.main, c.w.branch, c.w.path, prompt ?? `\`${c.w.branch}\` の作業を続けてください。`)}
                >
                  {c.run ? 'もう一度セッションを開始' : 'セッションを開始'}
                </Button>
              )}
              {c.ss.length === 0 && c.run?.state !== 'started' && (
                <Code source={`cd ${shq(c.w.path)} && claude${prompt ? ` ${shq(prompt)}` : ''}`} language="sh" />
              )}
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold>
            worktree {cards.length} · 実行中 {running} · 要対応 {waiting}
          </Text>
          <Button key="refresh" plain onPress={() => refresh($)}>
            更新
          </Button>
        </Box>
        {u.notice && (
          <Box flexDirection="row">
            <Text>{u.notice} </Text>
            <Button key="dismiss-notice" plain onPress={() => notice($, undefined)}>
              閉じる
            </Button>
          </Box>
        )}
        {lanes.map(g => {
          const inLane = cards.filter(c => c.group === g.id)
          const backlog = b.labels.backlog.filter(x => (x.group || UNGROUPED) === g.id)
          const isClosed = !!u.collapsed[g.id]
          const doneCount = inLane.filter(c => c.col === 'done').length
          return (
            <Box key={`lane-${g.id}`} flexDirection="column" marginTop={1}>
              <Button key={`lane-toggle-${g.id}`} plain onPress={() => toggle(g.id)}>
                {isClosed ? '▸' : '▾'} {g.name} <Text dimColor>worktree {inLane.length} · 完了 {doneCount}/{inLane.length} · バックログ {backlog.length}</Text>
              </Button>
              {!isClosed && (
                <Box flexDirection="column" paddingLeft={1}>
                  {COLUMNS.map(col => {
                    if (col.id === 'todo') {
                      if (backlog.length === 0) return null
                      return (
                        <Box key={`${g.id}-todo`} flexDirection="column">
                          <Text dimColor>{col.name}</Text>
                          {backlog.map(item => (
                            <Box key={`bl-${item.id}`} flexDirection="column" paddingLeft={2}>
                              <Button key={`sel-${item.id}`} plain onPress={() => select(item.id)}>
                                {firstLine(item.prompt, 60)}
                              </Button>
                              {u.selected === item.id && (
                                <Box flexDirection="row" paddingLeft={2}>
                                  <Button key={`start-${item.id}`} variant="primary" onPress={() => startBacklog($, item.id)}>
                                    worktree を作成
                                  </Button>
                                  <Button
                                    key={`drop-${item.id}`}
                                    onPress={() => editLabels($, l => ({ ...l, backlog: l.backlog.filter(x => x.id !== item.id) }))}
                                  >
                                    削除
                                  </Button>
                                </Box>
                              )}
                            </Box>
                          ))}
                        </Box>
                      )
                    }
                    const inCol = inLane.filter(c => c.col === col.id)
                    if (inCol.length === 0) return null
                    return (
                      <Box key={`${g.id}-${col.id}`} flexDirection="column">
                        <Text dimColor>{col.name}</Text>
                        {inCol.map(worktreeCard)}
                      </Box>
                    )
                  })}
                  <Box flexDirection="row" gap={1}>
                    <Box width={16} flexShrink={0}>
                      <Text dimColor>{'このグループに\n作業を追加\n（プロンプト）'}</Text>
                    </Box>
                    <Box flexGrow={1}>
                      <Input
                        key={`prompt-${g.id}`}
                        placeholder="例: カードに使っているモデル名を出す"
                        rows={6}
                        submitLabel="バックログに追加"
                        onSubmit={text => {
                          if (!text.trim()) return
                          void editLabels($, l => ({
                            ...l,
                            backlog: [...l.backlog, { id: shortId(), group: g.id, prompt: text.trim(), createdAt: Date.now() }],
                          }))
                        }}
                      />
                    </Box>
                  </Box>
                </Box>
              )}
            </Box>
          )
        })}
        <Box marginTop={1}>
          <Input
            key="new-group"
            placeholder="グループを追加（名前）"
            submitLabel="追加"
            onSubmit={name => {
              if (!name.trim()) return
              void editLabels($, l => ({ ...l, groups: [...l.groups, { id: shortId(), name: name.trim() }] }))
            }}
          />
        </Box>
      </Box>
    )
  })
}
