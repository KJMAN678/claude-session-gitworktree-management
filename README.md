# worktree-kanban

git worktree と Claude Code のセッションを、作業グループ別のカンバンで管理する Claude Code の mod（プラグイン）。
チャットの横にパネルとして常駐する。デザインは [mock/kanban](mock/kanban/)。

## インストール

GitHub に置いた場合（`<owner>/<repo>` はこのリポジトリ）:

```
/plugin install worktree-kanban --marketplace <owner>/<repo>
```

手元のフォルダから入れる場合:

```bash
claude plugin marketplace add /path/to/claude_session_gitworktree_management
```

```
/plugin install worktree-kanban@worktree-kanban
```

パネルが閉じていたら `/kanban` で開く。

## できること

- `git worktree list` の各 worktree をカードにし、main 比の ↑↓・差分行数・未コミット数を表示
- 列: バックログ / 作業中 / レビュー（`gh` で PR が open）/ 完了（PR マージ済み、または変更なし）
- この mod を入れているセッションの状態（実行中・入力待ち）、最後のメッセージ、タスクリストの進捗を表示（進捗は TaskCreate / TaskUpdate / TodoWrite と、デスクトップアプリのタスクリストから読む）
- 作業グループは手動ラベル。グループの追加、カードのグループ変更、グループへのプロンプト追加（バックログ）
- バックログから worktree を作成（`.claude/worktrees/kanban-<id>`、ブランチ `kanban/<id>`）

## 制限

- セッションはこの mod を読み込んでいるものだけが表示される
- 「worktree を作成」は worktree を作り、Claude デスクトップアプリの Code タブにその worktree で動く新しいセッションを開始する（プロンプトが最初の指示になる）。デスクトップアプリ以外（ターミナル）では開始できない
- 開始したセッションの状態をボードに出すには、そのセッションにもこの mod が読み込まれている必要がある
- 「いま変えているもの」は最後のメッセージの 1 行目。要約は未対応
- グループ・バックログは Claude Code の設定フォルダ内の mod 用ストアに保存される（リポジトリには書かない）
