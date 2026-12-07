import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Labels, Pr, Run, SessionInfo, Todo, Worktree } from '../types'
import {
  UNGROUPED,
  attachmentTargets,
  firstLine,
  parseAheadBehind,
  parsePicked,
  parseShortstat,
  parseWorktrees,
  withAttachments,
} from './board'
import { renderBoard } from './view'
import type { Actions } from './view'

type $ = EngineInterface

const PANE = 'worktree-kanban'
const TITLE = 'Worktree カンバン'
const REFRESH_MS = 15_000
const SESSION_TTL_MS = 24 * 60 * 60 * 1000

const board = atom({ plugin: 'worktree-kanban', key: 'board' } as const, null, { shape: 'board-4' })
const ui = atom({ plugin: 'worktree-kanban', key: 'ui' } as const, { collapsed: {}, drafts: {} }, { shape: 'ui-4' })

const EMPTY_LABELS: Labels = { groups: [], groupOf: {}, backlog: [], prompts: {}, runs: {}, committed: {} }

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
    // remember branches that got commits, so "level with base again" can be told from "just started"
    const fresh = worktrees.filter(w => !w.isMain && w.ahead > 0 && !labels.committed[w.branch])
    if (fresh.length > 0) {
      labels.committed = { ...labels.committed, ...Object.fromEntries(fresh.map(w => [w.branch, true as const])) }
      await $.store.set(labelsKey(main), labels)
    }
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

/**
 * Copies the picked files into the new worktree (`.claude/attachments/`, which
 * ignores itself) so moving or deleting the originals later does not matter.
 * Returns the copies; a file that cannot be copied is left out and reported.
 */
async function copyAttachments($: $, worktree: string, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return []
  const dir = `${worktree}/.claude/attachments`
  await $.process.run(['mkdir', '-p', dir])
  await $.fs.write(`${dir}/.gitignore`, '*\n').catch(() => undefined)
  const targets = attachmentTargets(dir, files)
  const done: string[] = []
  const failed: string[] = []
  for (const [i, src] of files.entries()) {
    const r = await $.process.run(['cp', src, targets[i]!])
    if (r.exitCode === 0) done.push(targets[i]!)
    else failed.push(src)
  }
  if (failed.length > 0) await notice($, `コピーできなかった添付ファイルがあります: ${failed.join(', ')}`)
  return done
}

/** Opens the macOS file dialog; resolves to the chosen absolute paths, or [] when cancelled or it cannot open. */
async function pickFiles($: $): Promise<string[]> {
  const script = [
    'set fs to choose file with prompt "添付するファイルを選んでください" of type {"public.image", "com.adobe.pdf", "public.text"} with multiple selections allowed',
    'set out to ""',
    'repeat with f in fs',
    'set out to out & POSIX path of f & linefeed',
    'end repeat',
    'return out',
  ].flatMap(line => ['-e', line])
  const r = await $.process.run(['osascript', ...script], { timeoutMs: 600_000 }).catch(e => ({
    exitCode: 1,
    stdout: '',
    stderr: e instanceof Error ? e.message : String(e),
  }))
  if (r.exitCode === 0) return parsePicked(r.stdout)
  // -128 is the person pressing キャンセル: not a failure
  if (!/-128|User canceled/.test(r.stderr)) await notice($, `ファイル選択を開けませんでした: ${firstLine(r.stderr, 200)}`)
  return []
}

async function startBacklog($: $, id: string): Promise<void> {
  const b = await read($, board)
  // the store, not the board: a just-added item reaches the board only after a refresh
  const item = b && (await readLabels($, b.main)).backlog.find(x => x.id === id)
  if (!b || !item) return
  const branch = `kanban/${item.id}`
  const path = `${b.main}/.claude/worktrees/kanban-${item.id}`
  const r = await $.process.run(['git', '-C', b.main, 'worktree', 'add', '-b', branch, path, b.base])
  if (r.exitCode !== 0) {
    await notice($, `worktree を作れませんでした: ${r.stderr.trim()}`)
    return
  }
  const copied = await copyAttachments($, path, item.files ?? [])
  const prompt = withAttachments(item.prompt, copied)
  await editLabels($, l => ({
    ...l,
    backlog: l.backlog.filter(x => x.id !== id),
    groupOf: { ...l.groupOf, [branch]: item.group },
    prompts: { ...l.prompts, [branch]: prompt },
  }))
  await update($, ui, u => ({ ...u, selected: branch, notice: `worktree を作りました: ${path}` }))
  await startSession($, b.main, branch, path, prompt)
}

const SESSION_ID = /local_[0-9a-f-]{36}/
/** The desktop session a run started; runs saved before the id was kept still carry it in their first line. */
const sessionIdOf = (run: Run | undefined) => run?.sessionId ?? run?.last.match(SESSION_ID)?.[0]

/** Switches the app's main pane to the session the card's worktree was started with. */
async function openSession($: $, branch: string): Promise<void> {
  const b = await read($, board)
  const id = sessionIdOf(b?.labels.runs[branch])
  if (!id) {
    await notice($, 'このカードから開始したセッションが見つかりません')
    return
  }
  try {
    const r = await $.mcp.call('ccd_window', 'open_session_in', { session_id: id, target: 'focus' })
    if (r.isError) {
      const text = r.content.map(c => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n')
      await notice($, `セッションを開けませんでした: ${firstLine(text, 200)}`)
    }
  } catch (e) {
    await notice($, `セッションを開けませんでした: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * Removes the card's worktree: first archives the desktop session this mod
 * started in it (reversible; a live one refuses, and then nothing is removed),
 * then `git worktree remove` without --force (git refuses when it holds
 * changes), then the branch if it is merged.
 */
async function removeWorktree($: $, branch: string, path: string, force = false): Promise<void> {
  const b = await read($, board)
  if (!b) return
  await update($, ui, u => ({ ...u, confirmRemove: undefined }))

  const sessionId = sessionIdOf(b.labels.runs[branch])
  let archived = false
  // a first try may have archived it and then failed at git (changes in the worktree): archiving twice errors
  const alreadyArchived = sessionId
    ? await $.mcp.call('ccd_session_mgmt', 'get_session', { session_id: sessionId }).then(
        g => g.content.some(c => 'text' in c && typeof c.text === 'string' && /"isArchived":\s*true/.test(c.text)),
        () => false,
      )
    : false
  if (sessionId && !alreadyArchived) {
    try {
      const a =await $.mcp.call('ccd_session_mgmt', 'archive_session', { session_id: sessionId, reason: `worktree ${branch} を削除するため` })
      const text = a.content.map(c => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n')
      if (a.isError || /not archived/i.test(text)) {
        await notice($, `セッションをアーカイブできないため、worktree は削除しません: ${firstLine(text, 160)}`)
        return
      }
      archived = true
    } catch (e) {
      await notice($, `セッションをアーカイブできないため、worktree は削除しません: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
  }

  // force only when the person chose "変更を捨てて削除": it drops uncommitted and untracked files
  const r = await $.process.run(['git', '-C', b.main, 'worktree', 'remove', ...(force ? ['--force'] : []), path])
  // archiving can clean the worktree up itself; then there is nothing left to remove
  const gone = r.exitCode !== 0 && /not a working tree|does not exist|No such file/i.test(r.stderr)
  if (r.exitCode !== 0 && !gone) {
    await notice($, `${archived ? 'セッションはアーカイブしました。' : ''}worktree は削除できませんでした: ${firstLine(r.stderr, 200)}`)
    return
  }
  const d = await $.process.run(['git', '-C', b.main, 'branch', '-d', branch])
  const drop = <T,>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).filter(([k]) => k !== branch))
  await editLabels($, l => ({
    ...l,
    groupOf: drop(l.groupOf),
    prompts: drop(l.prompts),
    runs: drop(l.runs),
    committed: drop(l.committed),
  }))
  await update($, ui, u => ({
    ...u,
    selected: u.selected === branch ? undefined : u.selected,
    notice:
      (archived ? 'セッションをアーカイブし、' : '') +
      (d.exitCode === 0 ? `worktree とブランチ ${branch} を削除しました` : `worktree を削除しました（ブランチ ${branch} は未マージのため残しています）`),
  }))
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
      : { state: 'started', last: firstLine(text, 140), sessionId: text.match(SESSION_ID)?.[0], startedAt: Date.now() }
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
    const { Text } = $.ui.resolve(e)
    lastRender = Date.now()
    const b = await read($, board)
    const u = await read($, ui)
    // gate on the last attempt, not the last success, so a failing git does not loop
    if (Date.now() - lastTry > REFRESH_MS) void refresh($)
    if (!b) return <Text dimColor>{u.notice ?? '読み込み中…'}</Text>

    const act: Actions = {
      select: id => void update($, ui, x => ({ ...x, selected: x.selected === id ? undefined : id })),
      openSession: branch => void openSession($, branch),
      toggle: g => void update($, ui, x => ({ ...x, collapsed: { ...x.collapsed, [g]: !x.collapsed[g] } })),
      refresh: () => void refresh($),
      dismiss: () => void notice($, undefined),
      setGroup: (branch, g) => void editLabels($, l => ({ ...l, groupOf: { ...l.groupOf, [branch]: g } })),
      addGroup: name => {
        if (name.trim()) void editLabels($, l => ({ ...l, groups: [...l.groups, { id: shortId(), name: name.trim() }] }))
      },
      renameGroup: (g, name) => {
        // the typed name has been submitted: show the saved one again
        void update($, ui, x => ({ ...x, drafts: Object.fromEntries(Object.entries(x.drafts ?? {}).filter(([k]) => k !== `name:${g}`)) }))
        const n = name.trim()
        if (!n) return
        void editLabels($, l =>
          g === UNGROUPED
            ? { ...l, ungroupedName: n }
            : { ...l, groups: l.groups.map(x => (x.id === g ? { ...x, name: n } : x)) },
        )
      },
      dropGroup: g =>
        void editLabels($, l => ({
          ...l,
          groups: l.groups.filter(x => x.id !== g),
          groupOf: Object.fromEntries(Object.entries(l.groupOf).filter(([, v]) => v !== g)),
          backlog: l.backlog.map(x => (x.group === g ? { ...x, group: UNGROUPED } : x)),
        })),
      setDraft: (g, text) => void update($, ui, x => ({ ...x, drafts: { ...x.drafts, [g]: text } })),
      addBacklog: (g, start, text) =>
        void (async () => {
          const u0 = await read($, ui)
          const prompt = (text ?? u0.drafts?.[g] ?? '').trim()
          if (!prompt) return
          // ponytail: files are copied when the worktree starts, so a file removed before then makes that copy fail (reported)
          const files = u0.picked?.[g] ?? []
          const id = shortId()
          await editLabels($, l => ({
            ...l,
            backlog: [...l.backlog, { id, group: g, prompt, ...(files.length > 0 && { files }), createdAt: Date.now() }],
          }))
          await update($, ui, x => ({ ...x, drafts: { ...x.drafts, [g]: '' }, picked: { ...x.picked, [g]: [] } }))
          if (start) await startBacklog($, id)
        })(),
      pickFiles: g =>
        void pickFiles($).then(files =>
          files.length === 0
            ? undefined
            : update($, ui, x => ({ ...x, picked: { ...x.picked, [g]: [...new Set([...(x.picked?.[g] ?? []), ...files])] } })),
        ),
      unpickFile: (g, file) =>
        void update($, ui, x => ({ ...x, picked: { ...x.picked, [g]: (x.picked?.[g] ?? []).filter(f => f !== file) } })),
      startBacklog: id => void startBacklog($, id),
      dropBacklog: id => void editLabels($, l => ({ ...l, backlog: l.backlog.filter(x => x.id !== id) })),
      askRemove: branch => void update($, ui, x => ({ ...x, confirmRemove: branch })),
      removeWorktree: (branch, path, force) => void removeWorktree($, branch, path, force),
      startSession: (branch, path, prompt) => void startSession($, b.main, branch, path, prompt),
    }
    return renderBoard($.ui.resolve(e), b, u, (e.props as { bodyColumns?: number }).bodyColumns ?? 80, act)
  })
}
