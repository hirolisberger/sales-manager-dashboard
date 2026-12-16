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

このリポジトリには `.github/workflows/ci.yaml` がある。GitHubの「New workflow」でテンプレートを選んだり、新しいファイルを作成したりする必要はない。手元のターミナルを閉じても、push後に始まったテストはGitHub側で続く。

1. [Actionsの実行一覧](https://github.com/hirolisberger/sales-manager-dashboard/actions)を開き、ブランチが `feature/day21`、イベントが `push` の実行を選ぶ。ローカルの `git rev-parse --short HEAD` と表示中のコミットが一致することを確認する。
2. 「Lint, tests, build and documents」（quality）と「MiniStack and Chrome E2E」（e2e）の両方に緑のチェックが付けば成功。失敗時は赤いジョブを開き、最初に失敗した手順を見る。qualityが失敗してe2eがスキップされた場合は、E2Eの結果は未確認となる。
3. PR作成後はPRの「Checks」で、mainとのマージ結果に対する実行も確認する。push時の実行とは別に記録される。

CI成功後もレビュー承認を待つ。承認後にPRをmainへマージし、day21タグを作成・pushする。Day 22は次回開始の指示を受けてから進める。

### ワークフローファイルのpushが拒否された場合だけ

今回は初回のpushで `workflow` 権限が不足していた。手元のGitが使うPersonal Access Token（PAT）の設定を確認する。CIで使う `GITHUB_TOKEN` は `contents: read` のままにする。

- [Fine-grained tokens](https://github.com/settings/personal-access-tokens)を使っている場合は、対象リポジトリを `sales-manager-dashboard` に限定し、Permissionsの `Contents` と `Workflows` を `Read and write` にする。
- [Tokens (classic)](https://github.com/settings/tokens)を使っている場合は、使用中のトークンの既存の権限を保持し、`workflow` にチェックを付けて「Update token」で保存する。

使っている種類の設定だけを更新し、同じブランチのpushを再試行する。再発行した場合は手元の認証保存先も更新する。トークンの値を会話・リポジトリ・ログに貼らない。[GitHubのscope説明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)、[PAT管理](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)を参照する。

## 7. 文書のエラーが出た場合

.cache/day21-documents.jsonのfileとcodeを確認する。MISSING_PUBLIC_LINK_TARGETなら相対パスとGit対象を、UNCLOSED_FENCEならコードブロックの閉じ忘れを、INVALID_SHELL_SYNTAXなら手順の引用符やif等を確認する。POSSIBLE_SECRETやNON_EXAMPLE_EMAILなら、公開対象から除き仮表記へ直す。診断には検出値を表示しない。

外部URLの疎通、見出しアンカー、Mermaidの表示や文章の内容そのものはこのチェックの対象外なので、レビューでも確認する。今回の実行結果と未確認事項は[DAY21_REVIEW.md](DAY21_REVIEW.md)を参照する。
