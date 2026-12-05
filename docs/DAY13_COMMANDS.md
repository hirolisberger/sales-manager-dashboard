# Day 13：売上入力の動作確認とコマンド解説

2026-12-03確認。sales-manager-dashboard/から実行する。Node.js 24.22.2 / Next.js 16.4.6 / Python 3.14.9 / MiniStack 1.5.33を使用する。[画面仕様](SALE_UI.md)、[検証記録](DAY13_REVIEW.md)、[記事](../qiita/day13-sales-registration-form.md)も参照。

## 1. 導入・現在のターミナルの環境

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
```

PATHはこのターミナルで付属Node/uvを優先する。UV_CACHE_DIRはキャッシュ先。ciはnpmの固定ロック、sync --lockedはPythonの固定ロックからapps/api/.venvへ導入する。仮想環境のactivateは不要で、uv runが選択する。シェル設定やグローバル環境は変更しない。導入済みならci/syncは省略できる。

## 2. MiniStackと手動確認用テーブル

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day13-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-data --env-file apps/api/.env.example init
```

upは準備完了まで待ってバックグラウンドで起動する。initは指定テーブルがなければ作り、既存データは消さない。day12-reviewやsales-manager-localとは別の保存先になる。--env-file /dev/nullはComposeの暗黙の.env読込を避ける指定。APP_ENVなどはこのコマンドだけに適用され、APIの設定見本より優先する。実AWSには接続しない。

## 3. ターミナルA：APIを起動し、そのまま動かす

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day13-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

8000番が使用中なら、既存APIのターミナルで停止するか、8001などへ変更する。その場合は後続のAPI_BASE_URLとcurlも合わせる。**開発モード・本番モードのどちらでもAとMiniStackが必要。手順8で停止するのはBだけ。**

## 4. ターミナルB：開発画面

別ターミナルでプロジェクトルートへ移動し、手順1のexportを設定する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

API_BASE_URLはNext.jsのサーバー側接続先。NEXT_PUBLIC_は付けない。既存.env.localは書き換えず、コマンドの指定を優先する。--より後はNext.jsへの引数。3000番が使用中なら3001などに変える。

http://127.0.0.1:3000/sales/newを開く。新規テーブルなら「登録に使える商品がありません」。商品登録へのリンクから次の架空商品を登録する。既に存在する場合は別コードを使うか、登録済みの商品を確認する。

| コード | 名称 | 税込標準単価 |
| --- | --- | --- |
| REVIEW13-COFFEE | コーヒー | 550 |
| REVIEW13-TEA | 紅茶 | 330 |

## 5. ブラウザーの確認項目

1. 売上登録へ戻り、計上日2026-01-01、コーヒーを選ぶ。単価550が初期表示され、変更できることを確認する。
2. 数量2にして明細追加、紅茶を選んで数量1。合計1,430円を確認する。不要な行を追加・削除でき、最後の1行は削除できない。
3. 単価550.5や数量1.5、未来日、商品未選択で登録し、欄ごとのエラーを確認する。丸めず、送信しない。
4. 正しい2明細へ戻して登録する。完了画面の計上日、ID、コーヒー1,100円・紅茶330円、合計1,430円を確認する。売上IDを次のAPI照合に使う。
5. 「続けて売上を登録」で入力が初期化される。商品と実売単価0を入力して登録できる。50行で追加を止める。
6. 売上入力を開いたまま別タブの商品管理で選択商品を無効化し、元の売上を登録する。商品が無効という案内と入力の保持を確認する。「商品候補を更新して入力し直す」は入力をクリアする案内を読み、押した後に無効商品が候補から消えることを確認する。必要なら商品管理から再有効化する。

ブラウザーで商品を改名しただけでは、必ずPRODUCT_CHANGEDになるわけではない。登録時点の現在名称はAPIが保存する。

## 6. ターミナルC：保存した売上の照合

```sh
read -r day13_sale_id
curl -i "http://127.0.0.1:8000/sales/$day13_sale_id"
```

最初のread実行後に待機するので、完了画面の売上IDだけを貼り付けてEnterを押す。その後curlを実行する。-iはヘッダーも表示する。HTTP 200、ETag v1、日付、全明細、total_amount_yen=1430を確認する。2回目以降に別の売上を登録した場合は、そのIDと金額で照合する。Cでもプロジェクトルートを使う。

## 7. 接続失敗と再送

AをCtrl+Cで止めてから新しい売上を登録すると、結果不明の案内と「同じ内容で再送」が出る。入力は固定される。Aで手順3を再実行し、**フォームを再読込せず同じ画面で再送する。** 登録完了を確認する。

保存後に応答だけ切れる状況は手動では確実に作れないため、手順9の架空API試験で再現する。再送情報は画面のメモリーだけで、タブ終了・再読込では引き継がない。

## 8. テスト・静的検証・ビルド

**Bのdev/startをCtrl+Cで停止する。AとMiniStackは動かしたまま。** 手順1の環境があるターミナルから実行する。

```sh
npm --prefix apps/web run test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked \
  ruff check --config apps/api/pyproject.toml apps/api scripts
node --check scripts/verify_day13_web.mjs
```

Node標準テスト246件（既存131＋追加115）で日付・整数入力・最大金額・明細数・応答・ヘッダー・中継の境界を確認する。lintはBiome、typecheckは型生成とtsc、buildは本番ファイルの生成。pytest337件は既存Pythonの回帰確認、Ruffは静的検証、node --checkは構文確認。すべて成功が期待値。

ES2017からES2020へ切り替えた後、古い増分キャッシュがBigIntの型エラーを保持する場合は、次だけを削除してtypecheckを再実行する。ソースやデータを削除する操作ではない。

```sh
rm -f apps/web/tsconfig.tsbuildinfo
npm --prefix apps/web run typecheck
```

## 9. 自動の実ブラウザー・実MiniStack試験

手順8のビルドと、インストール済みGoogle Chromeが必要。Chromeの実行ファイルが標準の場所にない場合はDAY13_CHROME_PATHを指定する。2本は別のコマンドとして実行し、行末に余分なバックスラッシュを付けない。

```sh
node scripts/verify_day13_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day13_live.py
```

前者は架空APIと本番Next.jsで14項目。保存後の応答消失・再送、503・商品変更も含む。後者は実Python APIとMiniStackで共通10項目、隔離した開発モードの登録1項目を加え、最後の出力がcheck_count=11になる。途中のブラウザー出力は10。101件の補助商品を含む104有効商品の全候補取得、2明細の保存、無効化後の拒否、0円の保存も検証する。

結果・画像は.cache/day13-web/、.cache/day13-live/browser/、全体結果は.cache/day13-live/result.json。自動試験は専用ポートとランダムなsales-manager-test-day13-*テーブルを使い、自分のサーバー・Chrome・テーブル・作業コピーだけを片付ける。手動A/B、day13-reviewテーブル、MiniStackは停止・削除しない。実API指定のDAY13_API_URLはスクリプト内部で空の専用テーブルを使う場合だけの設定で、普段のAPIへ向けない。

既存の商品画面も共通処理の回帰として確認した。必要ならビルド後に以下を実行でき、期待値は15項目成功。

```sh
node scripts/verify_day12_web.mjs
```

Tracebackやエラー終了は失敗。成功結果を開始時に削除するため、古い結果を今回の成功として扱わない。

## 10. ターミナルB：本番モードで同じ保存先を確認

Bは手順8で停止済み。AとMiniStackを動かしたまま、ビルド後に実行する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

devではなくstart。保存先は同じAPIのテーブルなので、devで登録した商品も候補に出る。過去の売上はAPIから参照できる。startはビルド済み画面をローカルで起動するもので、AWS配備やデータの本番環境への移動ではない。

終了時はA/BそれぞれCtrl+C。MiniStackを今回起動し、他の利用がない場合だけ通常のcompose downを使う。ボリューム削除・全体リセットは不要。
