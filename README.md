# worktree-kanban

git worktree と Claude Code のセッションを、作業グループ別のカンバンで管理する Claude Code の mod（プラグイン）。
チャットの横にパネルとして常駐する。デザインは [mock/kanban](mock/kanban/)。

<img src="images/sample-screen-01.png" width="720" alt="worktree-kanban の画面">

## 利用条件

- Claude デスクトップアプリの Code タブで使う（ターミナルの Claude Code ではセッションを開始できない）
- 対象のリポジトリに**コミットが 1 つ以上ある**こと。`git init` 直後（コミットなし）だと `main` が実体を持たず、「開始」で内部の `git worktree add -b kanban/<id> <path> main` が `fatal: invalid reference: main` で失敗し、セッションが作られない（ボードに「worktree を作れませんでした: …」と通知が出る）。最初のコミットは空で構わない:

  ```bash
  git init
  git commit --allow-empty -m "initial commit"
  ```

- 添付ファイル機能（「ファイルを添付」）は **macOS のみ**。ファイル選択に `osascript` を使うため、Windows / Linux では使えない（他の機能は OS を問わない）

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

## 使い方

1. git リポジトリ内で Claude Code を開くとパネルが出る（閉じていたら `/kanban`）。
2. 「グループを追加」でグループを作る。名前はレーン見出しの入力欄で直して Enter。
3. グループの入力欄に作業内容（プロンプト）を書く。
   - 「あとでやる」: バックログに積む（worktree もセッションもまだ作らない）
   - Enter または「開始」: worktree を作り、デスクトップアプリで新しいセッションを開始
   - 画像・PDF・テキストを渡すときは「ファイルを添付」を押し、macOS のダイアログで選ぶ（複数可。「外す」で取り消せる）。「開始」で worktree の `.claude/attachments/` にコピーされ、プロンプトの末尾に一覧が付いて、セッションが最初に Read で読む
4. カードの worktree 名を押すと詳細が開き、そのカードから開始したセッションにデスクトップアプリのメイン画面が切り替わる。グループの付け替え、セッションの再開始も詳細から。
5. カードは作業の進み具合に応じて右の列へ移る。パネルは 15 秒ごとに自動更新（「更新」で即時）。

## できること

- `git worktree list` の各 worktree をカードにし、main 比の ↑↓・差分行数・未コミット数を表示
- 列: バックログ / 作業開始（Claude が作業を開始した）/ 作業中（Claude が処理中）/ 作業完了（Claude が作業を完了した。未コミットの変更が残る）/ コミット済（commit 完了した）/ マージ済（main に入った。`gh` の PR マージ済み、または一度コミットしたブランチが main と同じになった）
- この mod を入れているセッションの状態（実行中・入力待ち）、最後のメッセージ、タスクリストの進捗を表示（進捗は TaskCreate / TaskUpdate / TodoWrite と、デスクトップアプリのタスクリストから読む）
- 作業グループは手動ラベル。グループの追加・名前変更・削除（中の worktree とバックログは未分類へ移る）、カードのグループ変更、グループへのプロンプト追加（バックログ）
- カードの worktree 名をクリックすると、そのカードから開始したデスクトップのセッションにメイン画面が切り替わる（詳細も開く。セッションが無いカードでは詳細だけ開く）
- カード詳細の「worktree を削除」で worktree を削除（確認あり）。そのカードから開始したデスクトップのセッションはアーカイブされ、ブランチはマージ済みのときだけ消える。未コミットの変更がある worktree は「変更を捨てて削除」を選んだときだけ削除できる（変更は戻せない）
- バックログから worktree を作成（`.claude/worktrees/kanban-<id>`、ブランチ `kanban/<id>`）

## 制限

- セッションはこの mod を読み込んでいるものだけが表示される
- 「worktree を作成」は worktree を作り、Claude デスクトップアプリの Code タブにその worktree で動く新しいセッションを開始する（プロンプトが最初の指示になる）。デスクトップアプリ以外（ターミナル）では開始できない
- 開始したセッションの状態をボードに出すには、そのセッションにもこの mod が読み込まれている必要がある
- 「いま変えているもの」は最後のメッセージの 1 行目。要約は未対応
- 添付ファイルはパネルへのドラッグ＆ドロップや貼り付けでは渡せない。「ファイルを添付」は macOS 専用で、ダイアログを開けないとき（sandbox の拒否など）は通知バーに理由が出る。「あとでやる」で積んだ項目の添付は元の場所を覚えておき、「開始」のときにコピーするので、それまでに元のファイルを移動・削除するとコピーできない（通知される）
- グループ・バックログは Claude Code の設定フォルダ内の mod 用ストアに保存される（リポジトリには書かない）
