# Day 25　最終版を手元で動かす

**記事と同じ自動確認はターミナルCだけで完結します。** 手順1〜4と7を使います。自分で入力して画面を見る場合だけ手順5でAとBを開きます。実AWSへのログイン、AWS CLI、LocalStackのトークン、Qiitaのアカウントは不要です。

## 1. 作業場所とツールを確認する（C）

すでに `sales-manager-dashboard` にいる方は次のcloneを省略します。新しく確認する場合だけ、別の空きディレクトリで以下を実行してください。レビュー中は `feature/day25`、承認後に完成版のタグができたら `--branch day25` を使えます。

```sh
git clone --branch feature/day25 https://github.com/hirolisberger/sales-manager-dashboard.git
cd sales-manager-dashboard
```

以降はこのリポジトリのルートで実行します。各ブロック内では1行ずつ実行し、エラーが出たらその時点で止めます。既存の作業用コピーの場合は `git status` でブランチと手元の変更を確認し、今回の新しいファイルがあることを確認します。過去のDayに切り替える必要はありません。

```sh
git status --short --branch
git log -1 --oneline
```

[開発環境の準備](DEVELOPMENT.md)に従い、Node.js、npm、Python、uv、Docker Compose、Google Chromeを用意してください。既存のmacOS Apple Silicon環境でリポジトリ直下の `.tools` を使う場合だけ、次の2行を実行します。新規cloneには `.tools` は含まれません。PATHはこのターミナルで優先するツール、UV_CACHE_DIRは依存パッケージのキャッシュ先です。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

```sh
node --version
npm --version
uv --version
docker compose version
```

確認時はNode.js 24.22.2、npm 11.19.1、uv 0.13.6、Python 3.14.9、Compose 2.40.3。Dockerを起動しておきます。開発サーバーや別のビルドは先にCtrl+Cで止めます。

## 2. 依存をロックから導入し、原稿を照合する（C）

初回と依存変更時に導入します。`npm ci` は既存の `apps/web/node_modules` を入れ直します。`uv sync` はプロジェクトごとの仮想環境を用意します。初回のパッケージやイメージの取得にはインターネット接続が必要です。

```sh
npm --prefix apps/web ci --no-audit --no-fund
uv sync --project apps/api --locked
uv sync --project infra/local-aws --locked --group contracts
uv sync --project infra/aws --locked
uv run --project apps/api --locked python --version
uv run --project apps/api --locked python scripts/verify_day25_series.py
```

最後の検査は[目次](SERIES.md)と本編25件のファイル名・見出し・公開予定日を照合します。`articles` が25なら件数が一致。Day 1の相対リンク4件と、独立した「はじめに」見出しのないDay 10・13は編集時の確認事項です。Qiita上の公開状態は取得しません。

Day 1のコミットとDay 2〜24のタグが手元にある場合は、さらに次を実行できます。浅いcloneで履歴が足りない場合は省略できます。

```sh
uv run --project apps/api --locked python scripts/verify_day25_series.py --tags
```

タグの参照先に記事とリンク先のパスがあるかをGitで調べます。`day25_uses_index` が `true` の間はDay 25だけGitの追跡対象を照合しています。タグ作成後は `false` を確認します。

## 3. MiniStackを起動する（C）

```sh
docker compose --env-file /dev/null -f compose.yaml ps
```

このプロジェクトのMiniStackがすでに `healthy` なら起動は省略します。空なら以下を実行します。`-d` でバックグラウンド起動し、`--wait` で準備完了まで待ちます。先に別のサービスが4566番を使っている場合は、所有者と用途を確認してから進めます。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
```

## 4. 記事の業務フローと復旧結果を確認する（C）

```sh
uv run --project apps/api --locked python scripts/verify_day20_e2e.py
uv run --project apps/api --locked python scripts/verify_day24_operations.py --ministack
```

1. 1行目は専用のテーブル、バケット、ユーザープールでFastAPIとNext.jsを起動し、Chromeも自動で操作します。本番モードのビルド中はプロンプトが戻るまで待ちます。`status` が `passed`、APIが8項目、ブラウザーが4件、`real_ministack` が `true`、`real_aws` が `false` なら成功です。日別880円と550円、月別1,430円、商品別1,100円と330円、CSVの3明細を内部で照合します。
2. 2行目は通知の発生と復帰を模擬し、MiniStackでSNSからSQSへの配信とバックアップからの復元を確認します。別の試験データで、復元先は版2・2明細・880円、取消済みの元表は版3・0円です。

試験専用のデータは実行後に片付けるため、後から手動用の画面には現れません。自動確認だけなら手順7へ進めます。

## 5. 自分で画面を操作する場合だけ（C → A → B）

手順3のMiniStackを起動したまま、Cで手動用のデータとアカウントを準備します。初回は商品2件と売上0件から始まり、2回目以降は既存データを保持します。

```sh
uv run --project apps/api --locked sales-manager-auth
```

A・Bでもルートに移動し、必要なら手順1のPATHとキャッシュの2行を設定します。以前のDayで環境変数を設定した場合は、新しいターミナルを使ってください。

**ターミナルA** でPython APIを起動し、画面の確認が終わるまで動かしておきます。

```sh
uv run --project apps/api --locked sales-manager-api \
  --env-file .cache/day19-review/api.env --port 8000
```

**ターミナルB** でNext.jsを起動し、こちらも動かしたままにします。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

AとBの準備ができたら、ブラウザーで `http://127.0.0.1:3000/login` を開き、`demo-admin` でログインします。自動生成されたパスワードは `.cache/day19-review/credentials.json` をエディターで手元だけで確認してください。ログやPRには貼り付けません。

- ほかの売上がない過去の連続した2日を選びます。1日目にコーヒー550円×2と紅茶330円×1をまとめて登録し、別の取引で紅茶330円×2を登録します。2日目にはコーヒー550円×1を登録します。
- 1件目のコーヒーを1杯に訂正し、2件目を取り消します。理由は架空の内容を使います。期間をこの2日に絞り、集計とCSVで手順4の内訳を確認します。同じ期間で繰り返すと以前の売上も含まれます。
- ログアウトしたらB、Aの順にCtrl+Cで終了します。詳しくは[ログイン確認の手順3〜7](DAY19_COMMANDS.md)を参照してください。

## 6. 追加の検査（任意、C）

手順5のサーバーは終了し、MiniStackだけ起動した状態で実行します。最初の2行はテンプレートの段階別構成と、Lambda用ハンドラーを経由する業務フローをローカルで検査します。

```sh
uv run --project apps/api --locked python scripts/verify_day22_infra.py --ministack
uv run --project apps/api --locked python scripts/verify_day23_lambda.py
uv run --project apps/api --locked pytest apps/api/tests scripts -q
uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
uv run --project infra/aws --locked cfn-lint -r ap-northeast-1 -t infra/aws/template.yaml infra/aws/monitoring.yaml
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web test
npm --prefix apps/web run build
uv run --project apps/api --locked python scripts/check_documents.py
```

Pythonのテスト、静的検査、API仕様、CloudFormationの文法、Webの静的検査・単体テスト・ビルド、公開文書を順に調べます。`yaml` が見つからない場合は、手順2の同期と手順6のAPI仕様検査の両方に `--group contracts` が付いているか確認します。結果は[検証記録](DAY25_REVIEW.md)と照合してください。

## 7. 終了（C）

今回自分で起動したMiniStackだけを停止します。以前からほかの作業で使用中なら、そのままにします。

```sh
docker compose --env-file /dev/null -f compose.yaml down
```

通常の `down` は名前付きボリュームを保持します。実AWSの公開・停止・撤去はこの手順に含めません。[Day 25完了後の運用判断](DAY25_OPERATIONS.md)は別に確認します。
