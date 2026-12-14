# Day 20：結合・画面E2Eテストの実行とコマンド解説

2026-12-14確認。すべて`sales-manager-dashboard/`で実行する。[テスト項目](TESTING.md)、[検証・レビュー記録](DAY20_REVIEW.md)、[記事](../qiita/day20-integration-and-e2e-tests.md)、[AWSの事前準備](AWS_PREPARATION.md)を参照する。

## 1. 今回使うターミナル

**Day 20の自動テストはターミナルCだけで実行できる。A/Bを自分で起動する必要はない。MiniStackは必要。**

| ターミナル | Day 20での役割 |
| --- | --- |
| A | 手動のPython API。自動テストでは使用しない |
| B | 手動のNext.js。自動テストでは使用しない。手順3のnpm ciを行うときだけ停止する |
| C | 環境設定、依存導入、MiniStack、自動テスト、結果確認 |

MiniStackは`up -d`でバックグラウンド起動する。Cを開き続ける必要はないが、テスト中はDockerとMiniStackを稼働させる。テストが独自にAPI・Next.jsを空きポートで起動し、独立したコピーで本番ビルドする。手動の`dev`と同じ`.next`を使わない。

## 2. ブランチと環境を設定（C）

```sh
git switch feature/day20
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

各行は別コマンド。`git switch`で今回のソースへ切り替える。レビュー中のため`day20`タグはまだ使わない。`PATH`は現在のシェルでプロジェクト内のNode.js/uvを優先し、`UV_CACHE_DIR`はキャッシュ先をプロジェクト内へそろえる。新規cloneで`.tools`がない場合は[開発環境の導入](DEVELOPMENT.md)を先に行う。

## 3. 依存をロックから導入（C）

`npm ci`を実施する場合はBのNext.jsをCtrl+Cで停止してから実行する。導入が済んだ後の手順4〜7は、A/Bを起動していなくても実行できる。

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
```

`npm ci`はpackage-lock.jsonの固定バージョンで再導入する。Day 20で開発依存へPlaywright Test 1.66.0を追加した。uvは各プロジェクトの`.venv`へ導入するため、システムPythonへのpip installや手動activateは不要。API仕様の確認に使うPyYAML等は`contracts`グループを**syncとrunの両方**へ指定する。

ブラウザー試験は、インストール済みGoogle Chromeを`channel: chrome`で使う。Chromeがない環境では先に公式Chromeを導入する。今回、Playwright用ブラウザーの自動ダウンロードやシステム全体へのCLI導入は行っていない。APIのみの確認はChrome不要。

## 4. MiniStackを起動・確認（C）

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
```

`--env-file /dev/null`で私用.envをComposeへ自動読込させず、`-f`で対象構成を固定する。`-d`でバックグラウンド起動し、`--wait`でヘルスチェックを待つ。`ps`で`aws-local`のhealthyと127.0.0.1:4566を確認する。実AWSのアクセスキーやLocalStack Auth Tokenは不要。

## 5. HTTP結合と実画面E2Eをまとめて実行（C）

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py
```

これは実行する1コマンド。ログイン待ちや`read`入力はなく、完了するまで待つ。通常のChromeウィンドウは開かず、専用プロファイルのheadless Chromeで動く。

PythonがMiniStackへ専用資源を作り、HTTPの8項目を実施する。次に独立したWebコピーを`next build`し、`next start`で専用サーバーを起動してPlaywrightの4シナリオを実行する。**手動でAを起動したり、Bで先にbuild/startしたりする必要はない。**

成功時はJSONの`status`が`passed`、`api_check_count`が8、`browser.status`が`passed`、`browser.test_count`が4になる。`synthetic_api:false`は画面向けAPIを差し替えていないことを示す。`real_aws:false`はMiniStackでの検証という意味。

```text
status: passed
api_check_count: 8
browser.status: passed
browser.test_count: 4
```

上の4行は期待値の説明で、実行コマンドではない。実際の結果は`.cache/day20-e2e/result.json`、公開用の確認例は[day20-verification.json](examples/day20-verification.json)へ記録する。テスト後は専用API/Next.js/Chrome、専用プール/テーブル/バケットと一時ファイルを削除する。MiniStackと手元のレビュー用データは保持する。

## 6. 結果を確認・APIだけ実行する場合（C）

```sh
python3 - <<'PY'
import json
from pathlib import Path
result = json.loads(Path('.cache/day20-e2e/result.json').read_text())
print('全体:', result['status'])
print('API:', result.get('api_check_count'))
print('ブラウザー:', result.get('browser', {}).get('status', '未実行'))
print('後片付け:', result['cleanup'])
PY
```

`python3 - <<'PY'`から最後の`PY`までをまとめて貼り付ける。Python標準ライブラリだけで結果JSONを読むため、別途pip installは不要。

ブラウザーが不要な場合は、次の1コマンドでHTTPの8項目だけを実行できる。

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py --api-only
```

`browser_skipped:true`となり、E2E成功とは扱わない。結果ファイルは直近の実行で置き換わる。全体レビューには手順5も実行する。

## 7. 単体テスト・静的検証・API仕様（C）

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py scripts/test_day20_e2e.py -q
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
```

各行は別コマンド。Pythonは既存617件と今回の補助処理9件、Nodeは524件を確認する。pytestは入力検証・金額・保存・集計・認証などの単体/アプリ内テストで、実接続8項目と画面E2E4件とは別。RuffはAPI用設定を明示し、Biomeは追加したe2e/configも含める。型チェックでは`next typegen`と`tsc --noEmit`を使う。この手順7はMiniStack・A/Bなしで実行できる。

## 8. エラー時・終了後

- MiniStackへ接続できない場合はDocker・手順4・4566番を確認する。A/Bを起動してもMiniStack停止の解決にはならない。
- Chromeが見つからない場合はインストール済みChromeを確認する。`--api-only`の成功だけでブラウザー試験完了とは扱わない。
- 画面試験の失敗は`.cache/day20-e2e/browser.log`、ビルドは`build.log`、APIは`api.log`を手元で確認する。ログをそのまま公開せず、必要箇所だけ確認する。
- 自動テストは削除エラーがあれば失敗する。失敗した場合はresult.jsonのcleanupも確認し、Dockerの全ボリュームや既存レビュー用資源を一括削除しない。
- 自動テストのデータは残らないため、その商品を手動の画面で探す必要はない。手動操作は[Day 19のアカウントと起動手順](DAY19_COMMANDS.md)を使う。その場合はMiniStack・A・Bの3つが必要。
- Day 20の実装・記事を確認後、レビュー承認を待つ。PRマージと`day20`タグは承認後、Day 21とQiita操作は別の指示で進める。
