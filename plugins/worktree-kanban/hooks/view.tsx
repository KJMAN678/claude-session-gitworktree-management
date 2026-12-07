import type { ElementTable, RenderChildren } from 'claude-code'

import type { BacklogItem, Board, Pr, Run, SessionInfo, UiState, Worktree } from '../types'
import { COLUMNS, UNGROUPED, columnOf, firstLine, progressOf, sessionsIn } from './board'
import type { Column } from './board'

// The mock's palette (mock/kanban/Main.dc.html). Every Text sets its color, so
// the board reads the same over a light or a dark app theme.
// Input / Select / Button draw in the app theme's text color, so the page, lane
// and card backgrounds and the body text color are left to the theme (undefined)
// instead of forced light: a forced white behind a dark theme's white text hid typing.
const C = {
  page: undefined,
  lane: undefined,
  card: undefined,
  line: '#8A8A84',
  empty: '#8A8A84',
  ink: undefined,
  sub: undefined,
  muted: '#8A8A84',
  accent: '#1D4ED8',
  run: '#2563EB',
  wait: '#EA580C',
  attn: '#C2410C',
  add: '#15803D',
  del: '#B91C1C',
  done: '#16A34A',
  idle: '#8A8A84',
  white: '#FFFFFF',
}
const COL_DOT: Record<Column, string> = {
  todo: C.idle, start: '#0F766E', work: C.run, finish: C.wait, commit: '#7C3AED', merged: C.done,
}
const COL_HINT: Record<Column, string> = {
  todo: 'worktree 未作成',
  start: 'Claude が作業を開始した',
  work: 'Claude が処理中',
  finish: 'Claude が作業を完了した',
  commit: 'commit 完了した',
  merged: 'マージした',
}
const COL_WIDTH = `${Math.floor(100 / COLUMNS.length)}%`
const GROUP_COLORS = ['#2563EB', '#7C3AED', '#0F766E', '#C2410C', '#DB2777', '#4D7C0F']
const PR_PILL: Record<Pr['state'], [string, string, string]> = {
  OPEN: ['#DBEAFE', '#1E40AF', 'レビュー中'],
  MERGED: ['#EDE9FE', '#5B21B6', 'マージ済み'],
  CLOSED: ['#EDEDEA', '#45453F', 'クローズ'],
}

export type Actions = {
  select: (id: string) => void
  /** shows the desktop session this card started in the app's main pane */
  openSession: (branch: string) => void
  toggle: (group: string) => void
  refresh: () => void
  dismiss: () => void
  setGroup: (branch: string, group: string) => void
  addGroup: (name: string) => void
  renameGroup: (group: string, name: string) => void
  /** its worktrees and backlog move to 未分類 */
  dropGroup: (group: string) => void
  setDraft: (group: string, text: string) => void
  /** text: what was submitted; without it the lane's draft is used */
  addBacklog: (group: string, start: boolean, text?: string) => void
  /** opens the file dialog; the chosen files join the lane's list */
  pickFiles: (group: string) => void
  unpickFile: (group: string, file: string) => void
  startBacklog: (id: string) => void
  dropBacklog: (id: string) => void
  startSession: (branch: string, path: string, prompt: string) => void
  /** branch, or undefined to cancel */
  askRemove: (branch: string | undefined) => void
  /** force: also drop uncommitted and untracked files */
  removeWorktree: (branch: string, path: string, force?: boolean) => void
}

type Card = {
  w: Worktree
  ss: SessionInfo[]
  run?: Run
  pr?: Pr
  col: Column
  group: string
  prompt?: string
}

const ago = (t: number) => {
  const m = Math.floor((Date.now() - t) / 60_000)
  if (m < 1) return 'たった今'
  if (m < 60) return `${m}分前`
  if (m < 24 * 60) return `${Math.floor(m / 60)}時間前`
  return `${Math.floor(m / 1440)}日前`
}

export function renderBoard(E: ElementTable, b: Board, u: UiState, bodyColumns: number, act: Actions) {
  const { Box, Text, Button, Input, Select, Progress, Code } = E
  const wide = bodyColumns >= 140 // six columns need more room than four did
  const withAside = bodyColumns >= 200

  const groups = [
    ...b.labels.groups.map((g, i) => ({ ...g, color: GROUP_COLORS[i % GROUP_COLORS.length] ?? C.idle })),
    { id: UNGROUPED, name: b.labels.ungroupedName ?? '未分類', color: C.idle },
  ]
  const groupOptions = groups.map(g => ({ value: g.id, label: g.name }))
  const cards: Card[] = b.worktrees
    .filter(w => !w.isMain)
    .map(w => {
      const ss = sessionsIn(b, w)
      const run = b.labels.runs[w.branch]
      const pr = b.prs[w.branch]
      return {
        w, ss, run, pr,
        col: columnOf(w, ss, pr, !!b.labels.committed[w.branch]),
        group: b.labels.groupOf[w.branch] ?? UNGROUPED,
        prompt: b.labels.prompts[w.branch],
      }
    })
  const isAttn = (c: Card) => c.ss.some(s => s.state === 'waiting')
  const running = cards.flatMap(c => c.ss).filter(s => s.state === 'running').length
  const attnCount = cards.filter(isAttn).length
  const repo = b.main.split('/').pop() ?? b.main

  // ---------- small pieces ----------

  const label = (text: string) => (
    <Text size="caption" weight="semibold" color={C.muted}>
      {text}
    </Text>
  )
  const pill = (text: string, bg: string, fg: string) => (
    <Text size="caption" weight="semibold" color={fg} backgroundColor={bg}>
      {` ${text} `}
    </Text>
  )
  const stateOf = (s: SessionInfo) => (s.state === 'running' ? { name: '実行中', dot: C.run } : { name: '入力待ち', dot: C.wait })
  const sessionLine = (s: SessionInfo) => (
    <Text size="footnote" color={C.sub}>
      <Text color={stateOf(s).dot}>● </Text>
      <Text weight="semibold" color={C.ink}>{s.model}</Text>
      <Text color={C.muted}> {stateOf(s).name}</Text>
    </Text>
  )
  const progressBlock = (c: Card, big: boolean) => {
    const p = progressOf(c.ss)
    if (p.total === 0) return null
    const color = p.done >= p.total ? C.done : isAttn(c) ? C.wait : C.accent
    const step = p.done >= p.total ? 'すべての手順が完了' : `${isAttn(c) ? '待機: ' : ''}${p.current ?? ''}`
    return (
      <Box flexDirection="column" gap={big ? 1 : 0}>
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text size="caption" color={C.sub}>{big ? '進捗' : step}</Text>
          <Text size="caption" mono color={C.sub}>{`${p.done}/${p.total}`}</Text>
        </Box>
        <Progress label={`${c.w.branch} の進捗`} value={p.done} max={p.total} valueText={`${p.done}/${p.total}`} color={color} />
      </Box>
    )
  }
  const summaryBox = (text: string, title: string) => (
    <Box flexDirection="column" backgroundColor={C.page} paddingX={1}>
      {label(title)}
      <Text size="footnote" color={C.ink}>{text}</Text>
    </Box>
  )
  // only a session's own words; the app's "Started session …" reply is not a summary
  const lastOf = (c: Card) => c.ss.find(s => s.last)?.last ?? ''
  const whenOf = (c: Card) => {
    const t = Math.max(0, ...c.ss.map(s => s.updatedAt), c.run?.startedAt ?? 0)
    return t ? ago(t) : '—'
  }
  const cardFrame = (key: string, isSelected: boolean, children: RenderChildren[]) => (
    <Box
      key={key}
      flexDirection="column"
      gap={1}
      paddingX={1}
      backgroundColor={C.card}
      borderStyle="round"
      borderColor={isSelected ? C.accent : C.line}
    >
      {children}
    </Box>
  )

  // ---------- cards ----------

  const worktreeCard = (c: Card) => {
    const selected = u.selected === c.w.branch
    const last = lastOf(c)
    return cardFrame(`card-${c.w.branch}`, selected, [
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Button
          key={`sel-${c.w.branch}`}
          plain
          onPress={() => {
            act.select(c.w.branch)
            if (c.run?.state === 'started') act.openSession(c.w.branch)
          }}
        >
          <Text size="caption" color={C.muted}>worktree </Text>
          <Text mono size="footnote" weight="medium" color={C.ink}>{c.w.branch}</Text>
        </Button>
        {isAttn(c) && pill('要対応', C.attn, C.white)}
      </Box>,
      c.prompt ? <Text weight="medium" color={C.ink}>{firstLine(c.prompt, 80)}</Text> : null,
      progressBlock(c, false),
      last ? summaryBox(last, 'いま変えているもの') : null,
      <Box flexDirection="column">
        {c.ss.map(sessionLine)}
        {c.ss.length === 0 && (
          <Text size="footnote" color={c.run?.state === 'failed' ? C.del : C.muted}>
            {c.run ? (c.run.state === 'started' ? 'セッション: デスクトップで開始済み' : 'セッション: 開始に失敗') : 'セッション: なし'}
          </Text>
        )}
      </Box>,
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        <Text size="caption" mono color={C.sub}>{`↑${c.w.ahead} ↓${c.w.behind}`}</Text>
        <Text size="caption" mono color={C.add}>{`+${c.w.added}`}</Text>
        <Text size="caption" mono color={C.del}>{`−${c.w.deleted}`}</Text>
        {c.w.dirty > 0 && <Text size="caption" color="#9A3412">未コミットあり</Text>}
      </Box>,
      <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap={1}>
        <Box flexDirection="row" gap={1}>
          {c.pr && pill(`#${c.pr.number} · ${PR_PILL[c.pr.state][2]}`, PR_PILL[c.pr.state][0], PR_PILL[c.pr.state][1])}
          {c.col === 'merged' && pill('worktree が残っています', '#EDEDEA', '#45453F')}
        </Box>
        <Text size="caption" color={C.muted}>{whenOf(c)}</Text>
      </Box>,
      selected && !withAside ? worktreeDetail(c) : null,
    ])
  }

  const backlogCard = (item: BacklogItem) => {
    const selected = u.selected === item.id
    return cardFrame(`bl-${item.id}`, selected, [
      <Button key={`sel-${item.id}`} plain onPress={() => act.select(item.id)}>
        <Text weight="medium" color={C.ink}>{firstLine(item.prompt, 80)}</Text>
      </Button>,
      <Box flexDirection="row" justifyContent="space-between">
        <Text size="footnote" color={C.muted}>{item.files?.length ? `添付 ${item.files.length} 件 · セッションなし` : 'セッションなし'}</Text>
        <Text size="caption" color={C.muted}>{ago(item.createdAt)}</Text>
      </Box>,
      selected && !withAside ? backlogDetail(item) : null,
    ])
  }

  // ---------- detail ----------

  const row = (name: string, value: RenderChildren) => (
    <Box flexDirection="row" gap={1}>
      <Box width={10} flexShrink={0}>
        <Text size="footnote" color={C.muted}>{name}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1}>{value}</Box>
    </Box>
  )

  const worktreeDetail = (c: Card) => {
    const p = progressOf(c.ss)
    const todos = c.ss.flatMap(s => s.todos)
    const canStart = c.ss.length === 0 && c.run?.state !== 'started'
    const prompt = c.prompt ?? `\`${c.w.branch}\` の作業を続けてください。`
    return (
      <Box flexDirection="column" gap={1}>
        {c.prompt && (
          <Box flexDirection="column" borderStyle="round" borderColor={C.line} paddingX={1}>
            {label('プロンプト')}
            <Text size="footnote" color={C.ink}>{c.prompt}</Text>
          </Box>
        )}
        {p.total > 0 && (
          <Box flexDirection="column">
            {progressBlock(c, true)}
            {todos.map(t => (
              <Text size="footnote" color={t.status === 'completed' ? C.muted : C.ink}>
                <Text color={t.status === 'completed' ? C.done : t.status === 'in_progress' ? (isAttn(c) ? C.wait : C.accent) : '#B5B5AF'}>
                  {t.status === 'completed' ? '● ' : '○ '}
                </Text>
                {t.text}
                {t.status === 'in_progress' && <Text size="caption" color={C.muted}>{isAttn(c) ? ' 入力待ち' : ' 作業中'}</Text>}
              </Text>
            ))}
          </Box>
        )}
        {row(
          'グループ',
          <Select
            key={`grp-${c.w.branch}`}
            options={groupOptions}
            value={c.group}
            onSelect={v => act.setGroup(c.w.branch, v)}
          />,
        )}
        {row('パス', <Text size="caption" mono color={C.ink}>{c.w.path}</Text>)}
        {row(
          'main 比',
          <Text size="caption" mono color={C.ink}>
            {`↑${c.w.ahead} ↓${c.w.behind} · `}
            <Text color={C.add}>{`+${c.w.added}`}</Text> <Text color={C.del}>{`−${c.w.deleted}`}</Text>
            {` · ${c.w.files} files`}
          </Text>,
        )}
        {row('PR', <Text size="footnote" color={C.ink}>{c.pr ? `#${c.pr.number} · ${PR_PILL[c.pr.state][2]}` : '—'}</Text>)}
        <Box flexDirection="column">
          {label('セッション')}
          {c.ss.map(s => (
            <Box flexDirection="column" backgroundColor={C.page} paddingX={1}>
              {sessionLine(s)}
              {s.last && <Text size="footnote" color={C.sub}>{s.last}</Text>}
            </Box>
          ))}
          {c.ss.length === 0 && (
            <Box backgroundColor={C.page} paddingX={1}>
              <Text size="footnote" color={c.run?.state === 'failed' ? C.del : C.muted}>
                {c.run
                  ? c.run.state === 'started'
                    ? 'デスクトップでセッション開始済み'
                    : `セッション開始に失敗${c.run.last ? `: ${c.run.last}` : ''}`
                  : 'セッションはまだありません。'}
              </Text>
            </Box>
          )}
        </Box>
        {canStart && (
          <Button key={`session-${c.w.branch}`} variant="primary" onPress={() => act.startSession(c.w.branch, c.w.path, prompt)}>
            {c.run ? 'もう一度セッションを開始' : '＋ セッションを開始'}
          </Button>
        )}
        {canStart && <Code source={`cd ${shq(c.w.path)} && claude${c.prompt ? ` ${shq(c.prompt)}` : ''}`} language="sh" />}
        {c.ss.some(s => s.state === 'running') ? (
          <Text size="footnote" color={C.muted}>セッションが動いている間は削除できません</Text>
        ) : u.confirmRemove === c.w.branch ? (
          <Box flexDirection="column" gap={1}>
            <Text size="footnote" color={C.del}>
              {`この worktree を削除します。${c.run?.sessionId || c.run?.last.includes('local_') ? '開始したセッションはアーカイブします。' : ''}未コミットの変更があると「削除する」では削除できません。`}
            </Text>
            {c.w.dirty > 0 && (
              <Text size="footnote" color={C.del}>
                「変更を捨てて削除」は、未コミットの変更と未追跡ファイルを消します。元に戻せません。
              </Text>
            )}
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              <Button key={`remove-yes-${c.w.branch}`} variant="primary" onPress={() => act.removeWorktree(c.w.branch, c.w.path)}>
                削除する
              </Button>
              {c.w.dirty > 0 && (
                <Button key={`remove-force-${c.w.branch}`} onPress={() => act.removeWorktree(c.w.branch, c.w.path, true)}>
                  変更を捨てて削除
                </Button>
              )}
              <Button key={`remove-no-${c.w.branch}`} onPress={() => act.askRemove(undefined)}>
                やめる
              </Button>
            </Box>
          </Box>
        ) : (
          <Button key={`remove-${c.w.branch}`} onPress={() => act.askRemove(c.w.branch)}>
            worktree を削除
          </Button>
        )}
      </Box>
    )
  }

  const backlogDetail = (item: BacklogItem) => (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column" borderStyle="round" borderColor={C.line} paddingX={1}>
        {label('プロンプト')}
        <Text size="footnote" color={C.ink}>{item.prompt}</Text>
      </Box>
      {item.files?.length ? (
        <Box flexDirection="column" borderStyle="round" borderColor={C.line} paddingX={1}>
          {label('添付ファイル')}
          {item.files.map(f => (
            <Text size="caption" mono color={C.ink}>{f}</Text>
          ))}
        </Box>
      ) : null}
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        <Button key={`start-${item.id}`} variant="primary" onPress={() => act.startBacklog(item.id)}>
          worktree を作って開始
        </Button>
        <Button key={`drop-${item.id}`} onPress={() => act.dropBacklog(item.id)}>
          削除
        </Button>
      </Box>
    </Box>
  )

  const aside = () => {
    const card = cards.find(c => c.w.branch === u.selected)
    const item = b.labels.backlog.find(x => x.id === u.selected)
    return (
      <Box
        width={44}
        flexShrink={0}
        flexDirection="column"
        gap={1}
        padding={1}
        backgroundColor={C.card}
        borderStyle="round"
        borderColor={C.line}
      >
        {label(card ? '選択中の worktree' : item ? '選択中のバックログ' : '詳細')}
        {card && <Text mono weight="medium" color={C.ink}>{card.w.branch}</Text>}
        {card && worktreeDetail(card)}
        {item && backlogDetail(item)}
        {!card && !item && <Text size="footnote" color={C.muted}>カードを選ぶと、ここに詳細が出ます。</Text>}
      </Box>
    )
  }

  // ---------- lanes ----------

  const cellOf = (key: string, children: RenderChildren[]) => (
    <Box
      key={key}
      width={wide ? COL_WIDTH : undefined}
      flexShrink={1}
      flexDirection="column"
      gap={1}
      minHeight={wide ? 3 : undefined}
      borderStyle={wide && children.length === 0 ? 'single' : undefined}
      borderColor={C.empty}
    >
      {children}
    </Box>
  )

  const lane = (g: (typeof groups)[number]) => {
    const inLane = cards.filter(c => c.group === g.id)
    const backlog = b.labels.backlog.filter(x => (x.group || UNGROUPED) === g.id)
    const isOpen = !u.collapsed[g.id]
    const total = inLane.length
    const doneCount = inLane.filter(c => c.col === 'merged').length
    const attn = inLane.filter(isAttn).length
    const draft = u.drafts?.[g.id] ?? ''
    const picked = u.picked?.[g.id] ?? []
    const byCol = (col: Column) =>
      col === 'todo' ? backlog.map(backlogCard) : inLane.filter(c => c.col === col).map(worktreeCard)

    return (
      <Box key={`lane-${g.id}`} flexDirection="column" gap={1} padding={1} backgroundColor={C.lane} borderStyle="round" borderColor={C.lane}>
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={1}>
          <Box flexDirection="row" alignItems="center" gap={1} flexGrow={1} flexShrink={1}>
            <Button key={`lane-toggle-${g.id}`} plain onPress={() => act.toggle(g.id)}>
              <Text color={C.sub}>{isOpen ? '▾ ' : '▸ '}</Text>
              <Text color={g.color}>■</Text>
            </Button>
            <Box flexGrow={1} flexShrink={1}>
              <Input
                key={`group-name-${g.id}`}
                value={u.drafts?.[`name:${g.id}`] ?? g.name}
                placeholder="グループ名"
                submitLabel="名前を変更"
                onInput={text => act.setDraft(`name:${g.id}`, text)}
                onSubmit={name => act.renameGroup(g.id, name)}
              />
            </Box>
          </Box>
          <Box flexDirection="row" alignItems="center" gap={1}>
            {attn > 0 && pill(`要対応 ${attn}`, C.attn, C.white)}
            <Text size="caption" color={C.sub}>{`worktree ${total} · 完了 ${doneCount}/${total}`}</Text>
            <Box width={12}>
              <Progress label={`${g.name} の完了`} value={doneCount} max={Math.max(total, 1)} valueText={`${doneCount}/${total}`} color={C.done} />
            </Box>
            {g.id !== UNGROUPED && (
              <Button key={`drop-group-${g.id}`} plain onPress={() => act.dropGroup(g.id)}>
                グループを削除
              </Button>
            )}
          </Box>
        </Box>
        {isOpen &&
          (wide ? (
            <Box flexDirection="row" gap={1}>
              {COLUMNS.map(col => cellOf(`${g.id}-${col.id}`, byCol(col.id)))}
            </Box>
          ) : (
            <Box flexDirection="column" gap={1}>
              {COLUMNS.map(col => {
                const list = byCol(col.id)
                if (list.length === 0) return null
                return (
                  <Box key={`${g.id}-${col.id}`} flexDirection="column" gap={1}>
                    <Text size="caption" weight="semibold" color={COL_DOT[col.id]}>{`● ${col.name}`}</Text>
                    {list}
                  </Box>
                )
              })}
            </Box>
          ))}
        {isOpen && (
          <Box flexDirection="column" gap={1} padding={1} backgroundColor={C.card} borderStyle="round" borderColor={C.line}>
            {label('このグループに作業を追加（プロンプト）')}
            {/* the Input's own submit button (beside the field, also Enter) starts the work */}
            <Input
              key={`prompt-${g.id}`}
              value={draft}
              placeholder="例: カードに使っているモデル名を出す"
              rows={4}
              submitLabel="開始"
              onInput={text => act.setDraft(g.id, text)}
              onSubmit={text => act.addBacklog(g.id, true, text)}
            />
            {picked.map(f => (
              <Box key={`picked-${g.id}-${f}`} flexDirection="row" alignItems="center" justifyContent="space-between" gap={1}>
                <Text size="footnote" color={C.ink}>{f.split('/').pop()}</Text>
                <Button key={`unpick-${g.id}-${f}`} plain onPress={() => act.unpickFile(g.id, f)}>
                  外す
                </Button>
              </Box>
            ))}
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              <Button key={`attach-${g.id}`} onPress={() => act.pickFiles(g.id)}>
                ファイルを添付
              </Button>
              <Button key={`later-${g.id}`} onPress={() => act.addBacklog(g.id, false)}>
                あとでやる
              </Button>
            </Box>
            <Text size="caption" color={C.muted}>※ 開始: worktree を作成してセッションを開始（Enter も同じ）／あとでやる: バックログに積むだけ。添付ファイルは worktree にコピーされ、セッションが最初に読みます</Text>
          </Box>
        )}
      </Box>
    )
  }

  // ---------- page ----------

  const board = (
    <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1}>
      {wide && (
        <Box flexDirection="row" gap={1} paddingX={1}>
          {COLUMNS.map(col => {
            const n = col.id === 'todo' ? b.labels.backlog.length : cards.filter(c => c.col === col.id).length
            return (
              <Box key={`colhead-${col.id}`} width={COL_WIDTH} flexShrink={1} flexDirection="column">
                <Text size="footnote" color={C.ink}>
                  <Text color={COL_DOT[col.id]}>● </Text>
                  <Text weight="semibold">{col.name}</Text>
                  <Text color={C.muted}>{` ${n}`}</Text>
                </Text>
                <Text size="caption" color={C.muted}>{COL_HINT[col.id]}</Text>
              </Box>
            )
          })}
        </Box>
      )}
      {groups.map(lane)}
      <Box flexDirection="column" padding={1} backgroundColor={C.card} borderStyle="round" borderColor={C.line}>
        {label('グループを追加')}
        <Input key="new-group" placeholder="グループ名" submitLabel="追加" onSubmit={act.addGroup} />
      </Box>
    </Box>
  )

  return (
    <Box flexDirection="column" gap={1} padding={1} backgroundColor={C.page}>
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={1}>
        <Box flexDirection="column">
          <Text size="caption" mono color={C.muted}>{`${repo} · ${b.base}`}</Text>
          <Text size="title" weight="bold" color={C.ink}>Worktree と Session</Text>
        </Box>
        <Box flexDirection="row" alignItems="center" gap={2}>
          <Text size="footnote" color={C.sub}>
            {'worktree '}
            <Text weight="bold" color={C.ink}>{String(cards.length)}</Text>
          </Text>
          <Text size="footnote" color={C.sub}>
            {'実行中 '}
            <Text weight="bold" color={C.accent}>{String(running)}</Text>
          </Text>
          <Text size="footnote" color={C.sub}>
            {'要対応 '}
            <Text weight="bold" color={C.attn}>{String(attnCount)}</Text>
          </Text>
          <Button key="refresh" onPress={act.refresh}>
            更新
          </Button>
        </Box>
      </Box>
      {u.notice && (
        <Box flexDirection="row" justifyContent="space-between" gap={1} paddingX={1} backgroundColor={C.card} borderStyle="round" borderColor={C.line}>
          <Text size="footnote" color={C.ink}>{u.notice}</Text>
          <Button key="dismiss-notice" plain onPress={act.dismiss}>
            閉じる
          </Button>
        </Box>
      )}
      {withAside ? (
        <Box flexDirection="row" alignItems="flex-start" gap={2}>
          {board}
          {aside()}
        </Box>
      ) : (
        board
      )}
    </Box>
  )
}

/** Single-quote for a POSIX shell, so a pasted command runs nothing inside the prompt. */
export const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`
