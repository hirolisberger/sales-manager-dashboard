# Day 15：集計APIの確認とコマンド解説

2026-12-06確認。sales-manager-dashboard/から実行する。Python 3.14.9 / uv 0.13.6 / MiniStack 1.5.33を使用する。[仕様](REPORTS.md)、[検証記録](DAY15_REVIEW.md)、[記事](../qiita/day15-sales-aggregation-api.md)も参照。

今回はAPIのJSONを確認する。集計ダッシュボードはDay 16の予定で、Next.jsの起動は不要。

| ターミナル | 用途 |
| --- | --- |
| A | 手動確認用Python APIを起動し、そのまま動かす |
| B | curl、テスト、ビルドなど |
| C | MiniStackの起動・状態確認、架空データ準備 |

## 1. 環境を設定

各ターミナルでプロジェクトルートへ移動してexportを設定する。syncは導入済みなら省略できる。

```sh
export PATH="$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
.tools/uv/bin/uv sync --project apps/api --locked
```

PATHは現在のターミナルだけでuvを優先し、UV_CACHE_DIRはキャッシュの保存先。sync --lockedはuv.lockを変更せずapps/api/.venvへ導入する。uv runがその仮想環境を使うためactivate不要。グローバル環境・シェル設定は変更しない。

## 2. C：MiniStackを起動・確認

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
```

up -dはバックグラウンド起動、--waitは準備待ち。aws-localがUp・healthyなら起動済みで、毎回起動し直す必要はない。--env-file /dev/nullは暗黙の.env読込を避ける。MiniStackが実際に停止していると集計データを読めない。

## 3. C：確認専用の架空データを用意

```sh
.tools/uv/bin/uv run --project apps/api --locked \
  python scripts/verify_day15_reports.py --prepare-review
```

sales-manager-test-day15-reviewを新規作成し、コーヒー・紅茶、期間内外の売上、数量訂正・取消・0円の売上を準備する。一時APIをスクリプトが起動してデータを登録し、終了時にAPIを停止する。**確認用テーブルは残す。** 普段のテーブルやday14-reviewを変更しない。

prepared=trueなら作成完了。.cache/day15-review-fixtures.jsonに商品ID・売上ID・期待値を保存する。prepared=falseなら確認用テーブルが既に存在するため、上書きや再投入をせず保持した状態。この場合は既存データを使って手順4へ進む。再実行で手動変更を元に戻す機能ではない。手動で内容を変更していれば以後の期待値も変わる。

## 4. A：手動確認用APIを起動

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day15-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

Aはcurl確認中そのまま起動する。手順3の一時APIは終了しているため、別途この起動が必要。環境変数はこのコマンドにだけ適用され、設定見本より優先する。8000番が使用中なら既存APIを停止するか8001などへ変え、後続curlも合わせる。

## 5. B：日別・月別・商品別を確認

次の3コマンドを順に実行する。

```sh
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-12-31&end_date=2026-01-03&group_by=day'
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-12-31&end_date=2026-01-03&group_by=month'
curl -i 'http://127.0.0.1:8000/reports/products?start_date=2025-12-31&end_date=2026-01-03'
```

-iはヘッダー表示。HTTP 200、Cache-Control: no-store、X-Request-ID、全体amount_yen=1430・quantity=4・sale_count=3が期待値。

- 日別：12月31日880円・1件、1月1日0円・0件、1月2日550円・1件、1月3日0円・1件。最後の0円は有効な取引なので件数を含む。
- 月別：2025-12は880円・1件、2026-01は550円・2件。期間外の日付を月全体として加算しない。
- 商品別：コーヒー1,100円・数量3・3件、紅茶330円・数量1・1件。行は商品ID昇順。商品別の件数4件を全体の件数3件と取り違えない。

## 6. B：商品を指定する

手順3が作ったファイルから紅茶IDを読み取る。

```sh
day15_tea_id=$(python3 -c 'import json; print(json.load(open(".cache/day15-review-fixtures.json"))["tea_id"])')
curl -i --get http://127.0.0.1:8000/reports/sales \
  --data-urlencode 'start_date=2025-12-31' \
  --data-urlencode 'end_date=2026-01-03' \
  --data-urlencode 'group_by=day' \
  --data-urlencode "product_id=$day15_tea_id"
```

$()は出力を変数へ保存する。--getは条件をURLへ付け、--data-urlencodeは値を適切に符号化する。紅茶だけの期待値は330円・数量1・売上1件。取消済みの紅茶660円は加算しない。

ファイルがない場合はAの/productsからDAY15-TEAのidを取得する。次のreadだけを実行し、IDを貼り付けてEnterを押してから、上のcurl部分だけを実行する。

```sh
read -r day15_tea_id
```

readはIDの入力待ちになる。仮の文字列をそのまま送ると422になる。

## 7. B：空結果と入力エラー

```sh
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-11-01&end_date=2025-11-02&group_by=day'
curl -i 'http://127.0.0.1:8000/reports/products?start_date=2025-11-01&end_date=2025-11-02'
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-12-31&end_date=2026-01-03'
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2024-01-01&end_date=2025-01-01&group_by=month'
curl -i 'http://127.0.0.1:8000/reports/products?start_date=2025-12-31&end_date=2026-01-03&status=all'
```

前の2本は200。日別は2日分のゼロ値の行、商品別はrows=[]。3本目はgroup_by不足の422 VALIDATION_ERROR、4本目は367日で422 PERIOD_TOO_LONG、5本目は集計へstatusを指定できないため422 VALIDATION_ERROR。意図した異常系の結果であり、集計処理の故障ではない。

## 8. B：単体・回帰・API仕様・配布物を検証

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked \
  ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --group contracts --locked \
  python scripts/verify_day04_contract.py
.tools/uv/bin/uv build --project apps/api --out-dir .cache/day15-dist --offline
```

pytestは412件（既存337＋集計75）、Ruffは静的検証、API仕様検証はYAML正本と独立した期待値の6グループ。API仕様用の固定依存はinfra/local-awsのcontractsグループから導入する。配布物生成はsdist/wheelを.cacheへ保存し、アプリをグローバルへインストールしない。--offlineはビルド依存のキャッシュが既にある前提で、不足する場合は環境導入を確認する。

単体テストでは実行環境を切り離し、366/367日、月末・年末・うるう日、0円、同一商品の複数明細、処理予算、数値上限、不整合なデータと同じIDの二重出現も確認する。AとMiniStackはこれらのテストには不要。

## 9. B：実API・MiniStackを自動検証

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day15_reports.py
```

MiniStackは起動が必要。AのAPIは不要で、スクリプトが専用ポートの実APIを起動する。ランダム名sales-manager-test-day15-*の新規テーブルで、年越し、訂正・取消、日付移動、101件の内部ページング、同一商品の複数行、366日を確認する。期待値はcheck_count=10、real_uvicorn_http=true、real_ministack=true、temporary_api_stopped=true、temporary_table_deleted=true。

結果は.cache/day15-live/result.json。開始時に古い成功結果を削除し、エラー終了は成功として扱わない。作成した一時API・一時テーブルだけを後片付けし、手動のA、day15-review、MiniStack、既存データ・ボリュームを停止・削除しない。

## 10. 終了

手動確認を終えたらAをCtrl+Cで停止する。確認専用テーブルは再確認に使えるよう保持する。MiniStackは他の利用がなければ通常のcompose downで停止でき、ボリューム削除や全体リセットは不要。今回はNext.jsのビルド・起動やAWS実環境への配備を行わない。
