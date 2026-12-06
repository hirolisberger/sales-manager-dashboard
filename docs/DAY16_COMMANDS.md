# Day 16：ダッシュボードの確認とコマンド解説

2026-12-06確認。すべてsales-manager-dashboard/で実行する。[仕様](DASHBOARD.md)、[レビュー記録](DAY16_REVIEW.md)、[記事](../qiita/day16-sales-dashboard.md)を参照。

| ターミナル | 手動確認での役割 |
| --- | --- |
| A | Python API。ブラウザーで確認する間は起動したまま |
| B | Next.js devまたはstart。ブラウザーで確認する間は起動したまま |
| C | MiniStackの起動、架空データ準備、curl、静的検証、自動テスト |

MiniStackはDockerのバックグラウンドで動く。Cを開いたままにする必要はないが、Docker・コンテナは起動が必要。**手動画面確認はMiniStack・A・Bの三つが必要。** 自動テストの起動関係は手順9で分けて説明する。

## 1. 各ターミナルの環境

プロジェクトルートへ移動した後、使うターミナルごとに設定する。既存の他Dayブランチにいる場合だけ、変更がないことを確認してgit switch feature/day16で切り替える。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

PATHはこのターミナルのNode/uvを優先し、UV_CACHE_DIRはキャッシュをプロジェクト内へ保存する。シェル設定やグローバル環境を変更しない。初回導入が必要な場合だけ次を実行する。

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
```

ci/syncはロックからnode_modulesとapps/api/.venvを導入する。uv runはこの仮想環境を使うためactivateは不要。

## 2. C：MiniStackの起動・確認

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
```

up -dはバックグラウンド起動、--waitは準備待ち、psは状態表示。Up・healthyなら起動済み。--env-file /dev/nullで暗黙の.env読込を避ける。ボリュームやイメージの削除は必要ない。

## 3. C：Day 15の架空データを共有する

```sh
.tools/uv/bin/uv run --project apps/api --locked \
  python scripts/verify_day15_reports.py --prepare-review
```

Day 15のsales-manager-test-day15-reviewをそのまま使う。存在しない場合だけ商品・売上・訂正・取消を投入する。prepared=trueは作成、falseは既存データ保持。一時APIは終了するが、テーブルは残る。普段のテーブルを変更せず、再実行で既存の手動変更を初期化しない。

期待値は2025-12-31〜2026-01-03の**1,430円・売上3件・数量4**。手動でこのテーブルを変更していれば値も変わる。商品IDなどは.cache/day15-review-fixtures.jsonへ保存される。

## 4. A：実APIを起動する

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day15-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

このコマンドだけに設定を適用し、確認専用テーブルへ接続する。Aは起動したままにする。8000番が使用中なら既存APIを停止するか8001などへ変更し、BのAPI_BASE_URLと以後のcurlも合わせる。

## 5. B：開発モードで起動する

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

Next.jsがloopbackの3000番で起動し、サーバー側からAへ接続する。開発モードは変更を反映する。まず次のURLをブラウザーで開く。

http://127.0.0.1:3000/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=day

/dashboardだけの場合は今月1日〜本日となるため、架空データの日付へ合わせる必要がある。

## 6. ブラウザーで確認する

| 操作 | 期待する表示 |
| --- | --- |
| 上のURLを開く | 1,430円・3件・数量4 |
| 集計明細を表示を開く | 12/31は880円・1件、1/1は0円・0件、1/2は550円・1件、1/3は0円・1件 |
| 月別を選び「集計する」 | 2025-12は880円、2026-01は550円。総売上は同じ |
| 紅茶を選び「集計する」 | 330円・1件・数量1。商品条件を保って日別/月別を変更できる |
| 全商品、期間2026-01-03〜同日 | 0円・1件・数量1。空結果の案内は出ない |
| 期間2025-11-01〜11-02 | 0円・0件・数量0、登録へのリンク。接続エラーは出ない |
| 期間2024-01-01〜2025-01-01 | 367日なので入力エラー。途中の集計を表示しない |
| 幅390px程度 | フォーム・指標は縦並び。表とグラフは領域内で横スクロール |

商品別はコーヒー1,100円・3件・数量3、紅茶330円・1件・数量1。商品別の件数を足した4件は全体の3件とは異なる。同じ売上に両商品が入っているため。

「最新の状態に更新」は同じ条件で再取得する。取得中の売上変更全体を同じ時点に固定する保証はない。商品名は現在のマスタ、取引時の名称は売上詳細で確認する。

## 7. C：APIと照合する

```sh
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-12-31&end_date=2026-01-03&group_by=day'
curl -i 'http://127.0.0.1:8000/reports/products?start_date=2025-12-31&end_date=2026-01-03'
```

-iはHTTPヘッダー表示。200、Cache-Control: no-store、amount_yen=1430・sale_count=3・quantity=4を画面と照合する。2本目にはgroup_byを指定しない。

## 8. C：単体・静的検証

```sh
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --group contracts --locked python scripts/verify_day04_contract.py
```

Nodeテストは入力・応答・合計・安全な失敗、Biomeは書式/静的検証、typecheckはルート型生成とTypeScript。Pythonは412件の回帰、RuffはPython静的検証、API仕様はYAML正本の6グループを確認する。これらにはA・B・MiniStackは不要。

## 9. Bのdevを止め、Cでビルド・自動ブラウザー検証

**BだけCtrl+Cで止める。** AとMiniStackは停止する必要はない。ビルド中に同じapps/webのdevを動かさない。

```sh
npm --prefix apps/web run build
node scripts/verify_day16_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day16_live.py
```

buildは本番用成果物を生成する。後の2コマンドは別々のコマンドで、順番に実行する。1行目の末尾へ不要なバックスラッシュを付けない。

- verify_day16_web.mjs：擬似APIと一時Next.js、本番モード・隔離Chromeを起動。MiniStack・A・Bは不要。異常応答・5秒超過・商品名取得失敗も確認。
- verify_day16_live.py：**MiniStackだけ起動が必要。A・Bは不要。** ランダム名の一時テーブル、一時の実API、Next.jsと隔離Chromeを自分で起動する。開発モードも作業コピーで確認し、普段の.next/devと環境ファイルを共有しない。

Google Chromeとインストール済み依存、本番ビルドが必要。Chromeの場所が異なる場合はDAY16_CHROME_PATHを指定する。結果は.cache/day16-web/result.jsonと.cache/day16-live/result.json。古い成功結果は開始時に削除し、終了コードが非0なら失敗として確認する。一時サーバー・プロファイルと実検証の一時テーブルを片付け、day15-reviewと既存MiniStack・Aは停止/削除しない。

## 10. B：本番モードを手元で確認

手順9のビルド成功後、**AとMiniStackが動いている状態で**Bから実行する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

startはビルド済みの画面を配信する。AWSへのデプロイではない。同じAPI・テーブルならdevで登録したデータもそのまま見える。手順5と同じURLで手順6を確認する。Aを止めていると「データを取得できませんでした」になるので、正常表示を確認するときはAも起動する。

終了時はA/BをそれぞれCtrl+Cで停止する。MiniStackは他で使わなければ通常のcompose downで止められる。確認データを保持するため、ボリューム削除や全体リセットは不要。
