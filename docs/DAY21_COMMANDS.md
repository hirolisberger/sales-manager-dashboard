# Day 21：CIと同じチェックを手元で実行する

2026-12-16確認。すべてsales-manager-dashboard/で実行する。[CIの構成](CI.md)、[検証・レビュー記録](DAY21_REVIEW.md)、[記事](../qiita/day21-github-actions-quality-checks.md)を参照する。

## 1. ターミナルと環境

Day 21のチェックはターミナルCで行う。Aの手動APIは不要。BのNext.jsはnpm ciと手順4の直接ビルドの前にCtrl+Cで停止する。手順3の単体・静的・文書確認にはMiniStack不要、手順5の実接続試験にはMiniStackが必要。

```sh
git switch feature/day21
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

各行は別コマンド。git switchは今回のソースへ切り替える。PATHとキャッシュ設定は現在のシェルに適用する。Day 21のタグはレビュー・PRマージ後に作成する。

## 2. 固定依存とactionlintを準備（C）

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
.tools/uv/bin/uv run --project apps/api --locked python scripts/install_actionlint.py
```

uvは各プロジェクトの.venvを使用する。手動activateやシステムPythonへのpip installは不要。actionlintはネット経由で公式の1.7.12を取得し、固定ハッシュが一致してから.tools/actionlint/actionlintへ保存する。ローカルでnpmをグローバル更新する必要はない。

## 3. 単体・静的・API仕様・文書・workflowを確認（C）

```sh
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts -q
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web test
.tools/uv/bin/uv run --project apps/api --locked python scripts/check_documents.py
.tools/actionlint/actionlint -shellcheck= -pyflakes= .github/workflows/ci.yaml
```

- RuffはAPI用設定を明示し、APIとscriptsの入力・保存・認証・補助処理などを確認する。
- pytestはAPIに加えscriptsのテストもまとめて実行する。文書チェック20件、従来のローカル接続境界4件も含む。
- API仕様はcontractsをrunにも指定する。PyYAML不足のエラーを避けるため、syncだけで指定を終えない。
- WebのlintはBiome、型はnext typegenとtsc、Nodeのテストは入力や通信等の検証。
- 文書スクリプトは公開候補を検査してJSONを.cacheへ保存する。コード例はbash -nで構文だけ確認し、例に書かれた処理を実行しない。
- actionlintはワークフローのキー・式・Actions入力等を確認する。成功時は通常何も表示されず、終了コード0となる。

## 4. 本番ビルドを確認（C・B停止後）

```sh
npm --prefix apps/web run build
```

これはbuildだけで、画面を起動し続けるコマンドではない。AやMiniStackを起動しておく必要もない。GitHubのqualityジョブでは使い捨てrunner上でこのコマンドを実行する。手元のNext.jsのdev/startと同時に同じビルド先を使わない。

## 5. 実HTTPと画面E2Eを確認（C）

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py
```

Day 20で作った試験を再利用する。MiniStackは必要で、A/Bの専用起動は不要。独立した本番ビルドと一時API/Webを使い、HTTP8項目・PC幅/390px幅の計4シナリオを確認する。status:passed、api_check_count:8、browser.test_count:4が期待値。データと一時サーバーは終了時に削除し、通常のMiniStackとレビュー用データを保持する。

GitHubのe2eジョブはCI専用のCompose projectを作り、終了時にそのボリュームも削除する。**そのCI用down --volumesコマンドを手元の通常projectへ転用しない。**

## 6. GitHub ActionsとPRを確認

[リポジトリのActions](https://github.com/hirolisberger/sales-manager-dashboard/actions)から、feature/day21の最新コミットを対象にしたCIを開く。qualityとe2eの両方が成功していることを確認する。PR作成後はChecksでマージ結果の実行も確認する。

ワークフローの追加だけで、CI成功をレビュー承認へ置き換えることはしない。PR作成・レビュー・mainマージ・day21タグは従来の順序で行い、Day 22は次回開始の指示を受けてから進める。

GitHubへ送るときにworkflowへの書き込み権限不足で拒否された場合は、GitHubの認証側を確認する。トークンの値を会話やリポジトリへ貼らず、成功するまではCIを実行済みとして扱わない。GitHubのActions設定による無効化・承認待ちも結果と分けて記録する。

### 今回のpushで確認したworkflow権限不足

GitHubがPersonal Access Tokenのworkflow scope不足を理由に、.github/workflows/ci.yamlの送信を拒否した。CI内のGITHUB_TOKENをwriteへ変更する問題ではなく、手元のGitからファイルを送る認証の権限である。

1. GitHubへリポジトリの所有アカウントでログインし、[Personal access tokens (classic)](https://github.com/settings/tokens)を開く。
2. pushに使うトークンを開き、既存のリポジトリ権限を保持してworkflowへチェックを付け、Update tokenで保存する。トークンの再発行が必要な場合は、手元の認証保存先も新しい値へ更新する。
3. fine-grained tokenを使う場合は、対象をsales-manager-dashboardに限定し、Repository permissionsのContentsとWorkflowsをRead and writeにする。
4. 値は共有せず、設定完了を知らせてから同じfeature/day21のpushを再実行する。

classicのworkflowは、Actionsワークフローファイルを追加・更新するためのscope。[GitHubのscope説明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)、[PAT管理](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)を参照する。アカウントやGit作者名を変更する必要はない。

## 7. 文書のエラーが出た場合

.cache/day21-documents.jsonのfileとcodeを確認する。MISSING_PUBLIC_LINK_TARGETなら相対パスとGit対象を、UNCLOSED_FENCEならコードブロックの閉じ忘れを、INVALID_SHELL_SYNTAXなら手順の引用符やif等を確認する。POSSIBLE_SECRETやNON_EXAMPLE_EMAILなら、公開対象から除き仮表記へ直す。診断には検出値を表示しない。

外部URLの疎通、見出しアンカー、Mermaidの表示や文章の内容そのものはこのチェックの対象外なので、レビューでも確認する。今回の実行結果と未確認事項は[DAY21_REVIEW.md](DAY21_REVIEW.md)を参照する。
