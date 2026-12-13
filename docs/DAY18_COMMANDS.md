# Day 18：CSV取り込みの動作確認とコマンド解説

2026-12-07確認。2026-12-13にAPI仕様検証用の依存グループ指定を修正。すべてsales-manager-dashboard/で実行する。[仕様](CSV_IMPORTS.md)、[結果](DAY18_REVIEW.md)、[記事](../qiita/day18-csv-import-validation-and-duplicates.md)を参照する。

| ターミナル | 役割 |
| --- | --- |
| A | Python API。手動で画面・curlを確認している間は起動したまま |
| B | Next.js devまたはstart。手動の画面確認中は起動したまま |
| C | Docker、確認データの準備、curl、テスト、ビルド |

MiniStackはバックグラウンドで動くためCを開き続ける必要はない。手動の画面確認にはMiniStack・A・Bが必要。前DayのA/Bは各ターミナルのCtrl+Cで止めてから設定を切り替える。自動ブラウザーテストは専用のAPI/Next.jsを起動するためA/B不要で、実MiniStackの試験にはDockerが必要。

## 1. ブランチと環境（各ターミナル）

```sh
git switch feature/day18
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

git switchは今回のソースへ切り替える。承認・マージ後にタグで確認する場合はgit switch --detach day18を使う。タグは現時点では未作成。PATH/UV_CACHE_DIRはこのターミナルのツール・キャッシュをプロジェクト内へ向ける。シェル設定ファイルを変更しない。

## 2. 依存関係をそろえる（C）

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
```

npm ciとuv syncはロックに沿ってnode_modulesと仮想環境へ導入する。今回は依存・ロック自体を変更していない。初回clone時は[開発環境](DEVELOPMENT.md)に従ってNode/uvを先に用意する。

infra/local-awsのAPI仕様検証用パッケージ（PyYAML、jsonschema、openapi-spec-validator）はcontractsグループにある。同期と実行の両方に--group contractsを付ける。--lockedはロックの整合性を確認する指定で、追加グループを選択する指定ではない。

## 3. MiniStackと確認用商品を準備（C）

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day18_imports.py --prepare-review
```

Dockerを起動し、sales-manager-test-day18-reviewへCOFFEE（税込550円）とTEA（330円）だけを登録する。初回はprepared=true、products=2、sales=0。既存ならprepared=falseとしてそのまま保持する。繰り返しても勝手に初期化しない。SAMPLE-001/002はブラウザーで自分が取り込むまで未使用。

## 4. API起動（A・そのまま維持）

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day18-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

.env.exampleのダミー設定に、確認用テーブルをOS環境変数で上書きする。私用.envは編集しない。Aは確認中に止めない。

## 5. 画面起動（B・そのまま維持）

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

http://127.0.0.1:3000/imports を開く。Next.jsの開発サーバーからAのAPIへ接続する。画面を開くだけでは取り込みを実行しない。

## 6. 画面で取り込み（ブラウザー）

1. 「取込テンプレートをダウンロード」し、保存したCSVを選ぶ。元の架空テンプレートはapps/web/public/sales-import-template.csvにもある。
2. 「CSVを検証」を押す。初回は新規2売上・3明細・新規分1,980円・数量4。まだ保存されない。
3. 「確認して一括登録」を押す。「取り込み完了」と二つの売上詳細リンクを確認する。SAMPLE-001は1,430円、SAMPLE-002は550円。
4. 同じファイルを再び選び、検証・登録する。新規0売上・登録済み2売上・新規分0円になる。売上は増えない。
5. ローカルのコピーを作り、単価330を330.5へ変えて試す。行3・unit_price_yenのエラーが出て登録ボタンが出ない。元テンプレートは編集しない。
6. 同じSAMPLE-001の数量だけを変更すると登録済みIDとの内容不一致になる。訂正は売上詳細の訂正画面を使う。

現在の日時に左右されないようサンプルの計上日は2026-01-01/02にしている。手元ですでに取り込んでいる場合、初回から登録済みになるのは正常。ブラウザーを再読込しても外部IDの重複防止は残る。

## 7. curlで事前検証と登録を確認（C・任意）

画面用SAMPLE-IDと区別するため、コピーのIDをCMDへ置き換える。以下のPythonはブロック全体を一度に実行する。

```sh
mkdir -p .cache
python3 - <<'PY'
import json
from pathlib import Path
text = Path('apps/web/public/sales-import-template.csv').read_bytes().decode('utf-8')
text = text.replace('SAMPLE-', 'CMD-')
Path('.cache/day18-input.json').write_text(json.dumps({'csv_text': text}), encoding='utf-8')
PY
curl -fsS http://127.0.0.1:8000/imports/sales/preview \
  -H 'Content-Type: application/json' \
  --data-binary @.cache/day18-input.json \
  -o .cache/day18-preview.json
python3 -m json.tool .cache/day18-preview.json
```

JSONはCSVの改行・BOMを安全にエスケープして運ぶ。curlはファイルをそのまま送る。valid=trueとpreview_hash、新規分合計を確認してから次へ進む。

```sh
python3 - <<'PY'
import json
from pathlib import Path
from uuid import uuid4
body = json.loads(Path('.cache/day18-input.json').read_text())
preview = json.loads(Path('.cache/day18-preview.json').read_text())
assert preview['valid'], 'CSVのエラーを修正して検証し直してください。'
body['preview_hash'] = preview['preview_hash']
Path('.cache/day18-commit.json').write_text(json.dumps(body), encoding='utf-8')
Path('.cache/day18-key.txt').write_text(str(uuid4()))
PY
curl -i http://127.0.0.1:8000/imports/sales \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(cat .cache/day18-key.txt)" \
  --data-binary @.cache/day18-commit.json
```

201とIdempotency-Replayed:false、新規分を確認する。再送を試す場合は**最後のcurlだけ**同じ内容で再実行する。201・Idempotency-Replayed:trueで元の結果が返る。Pythonをやり直すと新しい要求キーになるが、取込元IDが同じなら再検証後も二重登録しない。

## 8. 自動テストと静的検証（C）

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
```

pytestはCSVの全行検証・金額・日付・商品・競合・原子性・応答再送・外部ID・店舗境界などをメモリー上の保存層で確認し、既存機能の回帰も行う。Ruff/Biomeは静的検証、typecheckはTypeScript検証で、実DBの動作試験とは分ける。API仕様書はYAMLの18操作と入力・応答例を確認する。項目と結果は[確認記録](DAY18_REVIEW.md)を参照。

No module named 'yaml'となる場合は、手順2のinfra/local-awsの同期を--group contracts付きで実行し、上のAPI仕様検証コマンドも同じ指定で実行する。PyYAMLというパッケージをPythonではyamlとしてimportする。この検証にはMiniStackやターミナルA/Bの起動は不要で、ターミナルCだけで実行できる。

## 9. 本番ビルドと自動ブラウザーテスト（C）

**BのdevだけをCtrl+Cで止めてから**実行する。自動試験はAを使わないので、Aを起動していても停止していてもよい。MiniStackは実試験のため維持する。

```sh
npm --prefix apps/web run build
node scripts/verify_day18_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day18_imports.py
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day18_live.py
```

四つは別々のコマンド。行末にバックスラッシュを足さない。Chromeが必要で、macOS既定以外はDAY18_CHROME_PATHで実行ファイルを指定する。webは専用の模擬APIと本番Next.jsで失敗時も確認。importsは専用の実API/一時テーブルで保存を確認。liveは実API/MiniStackを通す本番ブラウザーと隔離した開発モードを確認。専用サーバーと一時テーブルを削除し、確認用reviewテーブルや既存サーバーは触らない。出力とスクリーンショットは.cache/day18-*へ保存する。

## 10. 本番モードを手元で確認（B）

Bのdevは停止済みで、手順9のbuildが成功している状態で実行する。**AとMiniStackは起動したまま**にする。停止しているなら手順3/4で再開する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

/importsで同じ確認をする。dev/startの違いはNext.jsの開発用/ビルド済み実行方式で、接続先API・テーブルが同じなら取り込んだ売上も共有する。AやMiniStackが停止していれば、ページが表示されてもCSV検証・登録は成功しない。

## 11. 終了（A/B/C）

A/BはそれぞれCtrl+C。MiniStackも止める場合のみCで実行する。

```sh
docker compose --env-file /dev/null -f compose.yaml down
```

通常downはボリュームを保持する。down -vやDockerのボリューム削除は保存した商品・売上・重複防止情報を消すため、今回の手順には含めない。CSV・応答・キーの作業ファイルは.cache内のローカル資料でGitには含めない。
