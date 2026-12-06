# Day 17：CSV出力・S3保存の確認とコマンド解説

2026-12-06確認。すべてsales-manager-dashboard/で実行する。[仕様](CSV_EXPORTS.md)、[結果](DAY17_REVIEW.md)、[記事](../qiita/day17-csv-export-and-s3.md)を参照。

| ターミナル | 手動確認の役割 |
| --- | --- |
| A | Python API。ブラウザー・curl確認中は起動したまま |
| B | Next.jsのdevまたはstart。画面確認中は起動したまま |
| C | MiniStack、架空データ、curl、テスト、ビルド |

MiniStackはDockerのバックグラウンドで動く。Cを開き続ける必要はないが、コンテナは起動が必要。手動の画面確認にはMiniStack・A・Bが必要。前DayのA/Bが動いている場合は、それぞれCtrl+Cで終了してから手順4/5の設定で起動する。

## 1. 各ターミナルの環境

プロジェクトルートで、使用するターミナルごとに設定する。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

PATHはこのターミナルのNode/uvを優先する。UV_CACHE_DIRはキャッシュをプロジェクト内へ置く。グローバル環境やシェル設定を変更しない。別Dayのブランチにいる場合は未保存の変更を確認し、git switch feature/day17で対象を合わせる。

依存未導入の場合だけ次を実行する。

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
```

ci/syncはロックを変更せずnode_modules/apps/api/.venvへ導入する。uv runが仮想環境を使うためactivateは不要。

## 2. C：MiniStackを起動・確認

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
```

up -dはバックグラウンド起動、--waitは準備待ち、psは状態表示。Up・healthyなら起動済み。--env-file /dev/nullは暗黙の.env読込を避ける。ボリュームの削除は不要。

## 3. C：Day 17専用の架空データを準備

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day17_exports.py --prepare-review
```

sales-manager-test-day17-reviewというDynamoDBテーブルと同名のS3バケットを準備し、コーヒー・紅茶、訂正・取消・0円・期間外の架空売上を投入する。一時APIは終了し、確認用テーブル・バケットは残す。Day 15や普段のデータは変更しない。

prepared=trueは新規準備、falseは既存データ保持。再実行で手動変更を初期化しない。新規準備したIDと期待値は.cache/day17-review-fixtures.jsonへ保存する。2025-12-31〜2026-01-03の期待値は1,430円・3件・数量4・4明細。

バケット単体の初期化コマンドも確認できる。準備済みならalready existsと表示し、データを保持する。

```sh
APP_ENV=local S3_EXPORT_BUCKET=sales-manager-test-day17-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  python -m sales_manager_api.export_bootstrap --env-file apps/api/.env.example
```

このコマンドは既存バケットを確認し、ない場合だけ作成する。awsモードは拒否し、403や接続失敗で別バケットを勝手に作らない。

## 4. A：APIを起動する

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day17-review \
  S3_EXPORT_BUCKET=sales-manager-test-day17-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

各環境変数はこのコマンドだけに適用される。テーブルとバケットの両方を手順3へ合わせる。APIは確認中そのまま動かす。8000番が使用中なら8001などへ変え、Bと後のcurlも合わせる。

## 5. B：開発モードで起動する

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

Next.jsサーバーがAへ接続する。ブラウザーからPythonやS3へ直接接続しない。次のURLを開く。

http://127.0.0.1:3000/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=day

## 6. ブラウザーで生成・ダウンロード

1. 総売上1,430円・3件・数量4を確認する。
2. 「この条件でCSV出力」の「CSVを作成して保存」を押す。
3. 「4明細・3件・数量4・税込￥1,430」とファイル名・取得期限が出る。
4. 「CSVをダウンロード」を押す。ブラウザーのダウンロード先へ保存される。
5. 月別へ変えても同じ期間なら明細の合計は同じ。紅茶だけなら330円・1明細・1件・数量1。
6. 「新しく出力する」は新しい要求キーでの生成。通信失敗後の「同じ要求で再試行」は同じキー・条件を再送する。

専用画面は次のURL。開始・終了日と商品を指定して「条件を設定」した後、CSVを作成する。/exportsだけなら今月の期間となるため、架空データの日付へ合わせる。

http://127.0.0.1:3000/exports?start_date=2025-12-31&end_date=2026-01-03

保存済みCSVは出力後の訂正・取消で変わらない。最新の状態を含める場合は新しく出力する。取得期限は完了から24時間で、期限後は410。期限到達は保存データの自動削除を意味しない。表計算ソフトでの実機確認は未実施なので、内容は次のPythonでも照合する。

## 7. C：APIから生成・取得する

Cの同じターミナルで順に実行する。変数はそのターミナルでだけ有効。

```sh
mkdir -p .cache
day17_key=$(python3 -c 'import uuid; print(uuid.uuid4())')
curl -fsS -D .cache/day17-export-headers.txt \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $day17_key" \
  --data '{"start_date":"2025-12-31","end_date":"2026-01-03"}' \
  http://127.0.0.1:8000/exports/sales -o .cache/day17-export.json
```

$()は生成したUUIDを変数へ保存する。--dataでPOST、-HでJSON形式と要求キー、-Dで応答ヘッダー、-oで本文だけをファイルへ保存する。-fsSはHTTPエラーで失敗し、エラーを表示する。新規生成は201、Idempotency-Replayed: false。

```sh
day17_export_id=$(python3 -c 'import json; print(json.load(open(".cache/day17-export.json"))["job_id"])')
curl -fsS "http://127.0.0.1:8000/exports/$day17_export_id"
curl -fsS -D .cache/day17-download-headers.txt \
  "http://127.0.0.1:8000/exports/$day17_export_id/download" \
  -o .cache/day17-sales.csv
```

1本目で出力IDを保存し、GETで情報を確認する。最後はS3へ直接アクセスせずAPIからCSVを取得する。Content-Typeはtext/csv; charset=utf-8、Content-Dispositionはattachment、Cache-Controlはno-store、nosniffとハッシュのヘッダーを返す。

```sh
python3 - <<'PY'
import csv
import hashlib
import json
from pathlib import Path
job = json.loads(Path('.cache/day17-export.json').read_text())
body = Path('.cache/day17-sales.csv').read_bytes()
assert body.startswith(b'\xef\xbb\xbf')
assert len(body) == job['byte_size']
assert hashlib.sha256(body).hexdigest() == job['sha256']
with Path('.cache/day17-sales.csv').open(encoding='utf-8-sig', newline='') as f:
    rows = list(csv.DictReader(f))
print('明細:', len(rows), '売上:', len({r['sale_id'] for r in rows}))
print('税込合計:', sum(int(r['line_amount_yen']) for r in rows))
print('数量:', sum(int(r['quantity']) for r in rows))
PY
```

utf-8-sigはBOMを除いて読み、csv.DictReaderが引用符・改行を処理する。期待値は明細4・売上3・税込合計1430・数量4。商品名は取引時の値で、数式候補にはアポストロフィを付けている。

## 8. C：同じ要求の再送を確認

```sh
curl -fsS -D .cache/day17-export-replay-headers.txt \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $day17_key" \
  --data '{"start_date":"2025-12-31","end_date":"2026-01-03"}' \
  http://127.0.0.1:8000/exports/sales -o .cache/day17-export-replay.json
python3 - <<'PY'
import json
from pathlib import Path
first = json.loads(Path('.cache/day17-export.json').read_text())
replay = json.loads(Path('.cache/day17-export-replay.json').read_text())
assert first == replay
print('同じ出力情報を再送しました。')
PY
```

201のままIdempotency-Replayed: trueとなり、最初の出力情報を返す。同じキーで条件を変えると409。最新データから再生成する場合は新しいUUIDを使う。24時間の取得期限も再送では延びない。

## 9. C：単体・静的・API仕様の検証

```sh
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --group contracts --locked python scripts/verify_day04_contract.py
```

Nodeは入力・応答・同一origin・ファイル整合性、Biome/TypeScriptは静的検証。PythonはCSV選別・数式対策・再送・競合・期限・保存失敗・SDK境界、API仕様はYAML正本を確認する。これらにはMiniStack・A・Bは不要。

## 10. Bのdevを止め、Cでビルドと自動検証

**BだけCtrl+Cで停止する。** 同じapps/webのdevを動かしたままbuildしない。AとMiniStackは停止する必要はない。

```sh
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day17_exports.py
node scripts/verify_day17_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day17_live.py
```

各行は独立したコマンド。不要な行末バックスラッシュで次のコマンドを連結しない。

| スクリプト | 起動条件・確認範囲 |
| --- | --- |
| verify_day17_exports.py | MiniStackが必要、Aは不要。一時の実APIでCSV/S3・101件・改変拒否・再起動を確認 |
| verify_day17_web.mjs | MiniStack・A・Bは不要。擬似API、一時本番Next.js、隔離Chromeで画面とダウンロード |
| verify_day17_live.py | MiniStackだけ必要。実API・一時テーブル/バケット・Next.js・隔離Chromeを自分で起動し、開発モードも検証 |

ブラウザー検証は本番ビルドとGoogle Chromeが必要。場所が異なる場合はDAY17_CHROME_PATHを指定する。結果は.cache/day17-exports/result.json、.cache/day17-web/result.json、.cache/day17-live/result.json。古い成功結果は開始時に削除し、終了コード非0は失敗として確認する。

自分で作ったランダム名の一時テーブル・バケットとファイル、一時API・Next.js・Chromeを片付ける。手動確認用のday17-review、既存MiniStack、A、ボリュームは保持する。隔離Chromeのダウンロードは.cache内で、普段のブラウザーのダウンロード先は変更しない。

## 11. B：本番モードを手元で確認

手順10のbuild成功後、**AとMiniStackを起動したまま**実行する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

startはビルド済み画面を配信する。AWSへの配備ではない。同じAPI・テーブル・バケットならdevと同じデータを使う。手順6を確認し、終了時はA/BをそれぞれCtrl+Cで止める。MiniStackは他で使っていなければ通常のcompose downで停止できる。ボリューム削除や全体リセットは不要。
