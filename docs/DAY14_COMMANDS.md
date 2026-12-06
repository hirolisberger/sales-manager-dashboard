# Day 14：売上検索・訂正・取消の確認とコマンド解説

2026-12-06確認。sales-manager-dashboard/から実行する。Node.js 24.22.2 / Next.js 16.4.6 / Python 3.14.9 / MiniStack 1.5.33。環境の導入は[DEVELOPMENT.md](DEVELOPMENT.md)、仕様は[SALE_MANAGEMENT_UI.md](SALE_MANAGEMENT_UI.md)、結果は[DAY14_REVIEW.md](DAY14_REVIEW.md)。架空の商品と売上だけを使う。

## ターミナルの役割

| ターミナル | 手動で画面を確認するときの役割 |
| --- | --- |
| A | Python APIを起動し、そのまま動かす |
| B | Next.jsをdevまたはstartで起動し、そのまま動かす。テスト/ビルド前に停止 |
| C | MiniStackの起動・状態確認、curlなど |

MiniStackはDockerのバックグラウンドで動く。起動済みなら毎回起動操作は不要。実MiniStackを使う自動試験では、Aの代わりに検証専用APIをスクリプトが起動・停止する。**手順9の自動試験と手順10の手動確認では、必要な起動が異なる。**

## 1. 環境と導入

各ターミナルでプロジェクトルートへ移動し、最初の2行を設定する。依存の導入済みならci/syncは省略できる。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
```

PATHは現在のターミナルだけで付属Node/uvを優先する。UV_CACHE_DIRはプロジェクト内のキャッシュ先。ciはpackage-lock、sync --lockedはuv.lockからapps/api/.venvへ導入する。uv runが仮想環境を選ぶのでactivate不要。シェル設定やグローバル環境は変更しない。

## 2. C：MiniStackと手動用の保存先

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day14-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-data --env-file apps/api/.env.example init
```

up -dはバックグラウンド起動、--waitは準備待ち。psでaws-localがUp・healthyなら稼働中。Composeの--env-file /dev/nullは暗黙の.env読込を避ける。initは指定テーブルがなければ作り、既存データは消さない。手動のday13-reviewや普段のsales-manager-localとは別の保存先。環境変数はそのコマンドだけに適用され、設定見本より優先される。

## 3. A：手動確認のAPIを起動

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day14-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

Aは手動確認中そのまま動かす。8000番が使用中なら既存APIを停止するか8001などへ変え、後続API_BASE_URL/curlも合わせる。MiniStackも動作が必要。

## 4. B：開発画面

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

API_BASE_URLはサーバー側設定で、ブラウザー用のNEXT_PUBLIC_は付けない。既存.env.localを書き換えず、このプロセスの指定を優先する。--より後はNext.jsへの引数。画面はhttp://127.0.0.1:3000/sales。

## 5. 画面で登録→検索→訂正→取消

新規テーブルでは空結果になる。次の順序で確認する。過去の確認データがある場合、別の商品コード・新しい売上で行う。

1. 商品管理でREVIEW14-COFFEE／コーヒー／550円、REVIEW14-TEA／紅茶／330円を登録する。
2. 売上登録で計上日2026-01-01、コーヒー2個、紅茶1個。1,430円で保存し、「売上詳細へ」を押す。保存時の名称と版1、登録履歴を確認する。
3. 売上検索で開始2026-01-01、終了2026-01-31、商品を紅茶、状態すべてにして「検索する」。売上全体1,430円、一致する明細330円・数量1を確認する。
4. 詳細から「売上を訂正」。コーヒー数量を1、計上日を2026-01-02、理由を「数量と計上日の訂正」として保存。880円・版2、履歴の変更前後を確認する。理由が空白だけなら保存できない。
5. 詳細から「売上を取消」。880円の対象を確認し、理由を「誤登録のため取消」、確認チェックを入れて保存。取消済み・版3になり、880円と明細が残る。訂正・取消リンクがなくなる。
6. 紅茶・状態「有効な売上」でこの売上が除かれ、「取消済み」で参照できることを確認する。取消は復活できないため、以後の確認には別の売上を使う。

追加の確認は別の売上で行う。11件以上なら検索の次ページを確認できる。履歴も11版以上で次ページが出る。商品管理で無効化した商品の既存明細は、訂正で保存時の名称を保って数量・単価を変えられる。新しい明細には有効な商品を選ぶ。

## 6. 競合と再送

- **訂正の競合**：同じ売上の訂正を2タブで開く。片方を保存してからもう片方も保存すると版不一致になる。後者は上書きせず、「最新の売上を読み直す」で取得し直す。未保存の入力は引き継がない。
- **取消の競合**：取消画面を開いた後、別タブで同じ売上を訂正する。古い取消画面の保存は拒否し、変更後の売上を勝手に取り消さない。
- **結果不明**：Aを停止して訂正/取消すると再送の案内になる。Aで手順3を再実行し、フォームを再読込せず同じ画面で再送する。
- **保存後に応答だけ消失**：手動では確実に再現できないため、手順9の架空API試験で確認する。同じキー・本文・If-Matchを再送し、成功後は詳細をGETし直す。

再送情報はフォーム内のメモリーだけ。タブを閉じた場合は登録結果を検索・詳細で確認してから操作を再開する。

## 7. C：APIでも最新版と履歴を照合

次のreadだけを実行する。

```sh
read -r day14_sale_id
```

売上IDの入力待ちになるので、詳細画面のIDだけを貼り付けてEnter。通常のプロンプトに戻ったら、同じCで次を実行する。

```sh
curl -i "http://127.0.0.1:8000/sales/$day14_sale_id"
curl -i "http://127.0.0.1:8000/sales/$day14_sale_id/revisions?limit=10"
```

-iはヘッダー表示。手順5の基本例だけを行った場合はcancelled・version=3・total_amount_yen=880、履歴が登録・訂正・取消の3版。追加の訂正をした場合はその分だけ版が増える。curlを実行するにはAとMiniStackが必要。

## 8. B：自動テスト・静的検証・ビルド

**Bのdev/startをCtrl+Cで停止してから実行する。** Aは動いていても停止中でもよく、MiniStackは手順9の実試験に必要。

```sh
npm --prefix apps/web run test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked \
  ruff check --config apps/api/pyproject.toml apps/api scripts
node --check scripts/verify_day14_web.mjs
```

Node324件（既存246＋追加78）、Python337件、Biome・型検査・本番ビルド・Ruffが成功することを確認する。Nodeは期間・商品条件・版・理由・明細ID・応答・中継の境界を検証する。Pythonは既存APIの回帰。typecheckは型生成とtsc、buildは本番ファイル作成でありAWSへの配備はしない。

## 9. B：実ブラウザー・実MiniStack試験

手順8のビルドとインストール済みGoogle Chromeが必要。Chromeが標準パスにない場合はDAY14_CHROME_PATHへ実行ファイルのパスを指定する。

```sh
node scripts/verify_day14_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day14_live.py
```

2本を別々のコマンドとして実行し、末尾に余分なバックスラッシュを付けない。

| スクリプト | AのAPI | MiniStack | 期待値 |
| --- | --- | --- | --- |
| verify_day14_web.mjs | 不要。架空APIを自動起動 | 不要 | check_count=20 |
| verify_day14_live.py | 不要。実APIを自動起動 | 起動が必要 | 途中のブラウザー17、最後の全体18 |

前者は保存後の応答消失と再送、503・不正応答も再現する。後者は新規のsales-manager-test-day14-*一時テーブルで保存結果を照合し、隔離した開発モードの訂正・取消も確認する。スクリプトが起動したAPI・画面・Chromeと一時テーブル・作業コピーだけを片付ける。手動A/B、day14-review、既存テーブル、MiniStackとボリュームは停止・削除しない。DAY14_API_URLは空の専用テーブルを使う検証内部の設定で、普段のAPIへ向けない。

結果と画像は.cache/day14-web/、.cache/day14-live/browser/、全体結果は.cache/day14-live/result.json。開始時に過去の成功結果を削除する。Tracebackやエラー終了は失敗なので、最後の成功JSONまで確認する。

共用した登録フォームの回帰も必要なら実行できる。期待値は14項目成功。

```sh
node scripts/verify_day13_web.mjs
```

## 10. AとB：本番モードを手元で確認

Aで手順3のAPIが稼働していること、CでMiniStackがhealthyなことを確認する。手順9の検証専用APIは終了しており、手動確認には使えない。

Bは停止済みの状態で、ビルド後に実行する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

/salesで手順5と同じ操作を確認する。devとstartで同じAPI・テーブルを使えば同じ商品と売上を参照する。startはAWS配備ではない。終了時はA/BをそれぞれCtrl+C。MiniStackを今回起動し他の利用がない場合だけ通常のcompose downを使い、ボリュームを消さない。
