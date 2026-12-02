# Day 12：商品画面の動作確認とコマンド解説

2026-11-30作成。作業場所はsales-manager-dashboard/。架空の商品だけを使う。Python APIはDay 7のまま、Next.js 16.4.6 / Node.js 24.22.2 / Python 3.14.9 / MiniStack 1.5.33を使用する。[画面仕様](PRODUCT_UI.md)と[確認記録](DAY12_REVIEW.md)も参照。

## 1. 導入・環境設定

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
```

プロジェクトルートから実行する。PATHは現在のターミナルでだけ付属Node/uvを優先する。UV_CACHE_DIRはキャッシュの保存先。ciは固定package-lockから導入、sync --lockedは固定Python依存をapps/api/.venvへ導入する。activateは不要で、以後uv runがその仮想環境を選ぶ。シェル設定・グローバル環境は書き換えない。既存の導入が済んでいればci/syncは省略できる。

## 2. MiniStackと手動確認用の専用テーブル

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day12-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-data --env-file apps/api/.env.example init
```

upはバックグラウンド起動と準備待ち。--env-file /dev/nullで暗黙の.env読込を避ける。initはこの名前のテーブルがなければ作り、既存の商品は消さない。従来のsales-manager-localを変更しない。環境変数の指定はそのコマンドにだけ適用し、見本ファイルより優先される。

## 3. ターミナルA：Python APIを起動したままにする

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day12-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

8000番で待ち受ける。すでに別のAPIが使っている場合は、そのターミナルで止めるか、--port 8001へ変更し、後続のAPI_BASE_URLとcurlも8001に合わせる。**商品画面の開発・本番モードの両方で、ターミナルAとMiniStackを動かしておく。**

## 4. ターミナルB：画面を起動

別ターミナルでもプロジェクトルートへ移動し、手順1のPATH/UV_CACHE_DIRを設定する。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

API_BASE_URLはNext.jsからPythonへ接続するサーバー側設定。NEXT_PUBLIC_を付けない。既存の.env.localは書き換えず、このプロセスの指定を優先する。--より後はNext.jsへの引数。3000番が使用中なら3001などへ変更する。

ブラウザーでhttp://127.0.0.1:3000/productsを開く。新規テーブルなら「該当する商品はありません」。ホームのサイドバーから商品管理へ移動することもできる。

## 5. ブラウザーから登録・編集・無効化

1. 「商品を登録」→コードREVIEW12-COFFEE、名称コーヒー、税込標準単価550を入力する。登録後は一覧へ戻る。
2. 同じコードをもう一度登録し、重複のメッセージと入力の保持を確認する。別コードへ変更すれば登録可能。
3. コードの小文字、空白だけの名称、550.5円を入力し、欄ごとのエラーと未送信を確認する。小数は丸めない。
4. 一覧の「編集」から名称・価格600を変更する。コードは編集できない。利用状態を無効にすると保存前の案内が出る。
5. 保存後に利用状態で「無効」を選び「絞り込む」。再び編集して有効へ戻す。商品は削除されず同じIDを保つ。
6. 11件以上なら次ページへ移動できる。絞り込みは最初のページへ戻る。条件変更後に古いカーソルURLを使うと取得し直しを案内する。
7. 同じ商品の編集を2つのタブで開き、片方を保存してからもう片方も保存する。後者は版の競合になり、「最新の商品を読み直す」で前者の変更を確認できる。

確認用テーブルは残る。同じコードを使って再確認する場合、既存商品を編集するか、異なるコードを入力する。無効化してもコードは再利用できない。

## 6. ターミナルC：APIでも保存を確認

```sh
curl -i 'http://127.0.0.1:8000/products?limit=10'
curl -i 'http://127.0.0.1:8000/products?is_active=false&limit=10'
```

-iは応答ヘッダーも表示する。itemsのname・価格・is_active・versionを画面と比較する。一覧は商品UUID順で登録順ではない。商品APIの要求キー・版・次ページの説明は[Day 7手順](DAY7_COMMANDS.md)に記録している。

## 7. 接続失敗・復帰

一覧表示中にターミナルAをCtrl+Cで止め、画面の「最新の状態に更新」を押すと取得失敗になる。Aで手順3を再実行して更新すると復帰する。

フォーム送信時に保存結果を確定できない場合は、入力を固定して「同じ内容で再送」を表示する。画面を開いたままAを復帰させて再送する。保存完了後に通信が途切れる場合は手動で確実に再現できないため、手順9の架空API試験が保存後の応答消失を再現する。再送待ちのフォームは再読込せず、同じ画面で続ける。

## 8. 自動テスト・型・ビルド

ビルドに入る前にターミナルBの開発／本番サーバーをCtrl+Cで止める。ターミナルAとMiniStackは動かしたままでよい。

```sh
npm --prefix apps/web run test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked \
  ruff check --config apps/api/pyproject.toml apps/api scripts
node --check scripts/verify_day12_web.mjs
```

testはNode標準で入力境界・応答・更新ヘッダー・中継のOrigin/HostとJSON・安全なエラーを検証する。lintはBiome、typecheckはNext.js型生成とtsc、buildは本番用ファイル生成。pytestはPythonの既存APIとDay 11起動待ち修正の回帰確認、Ruffは静的検証、node --checkは検証スクリプトの構文確認。各コマンドを1行ずつ実行し、末尾に不要なバックスラッシュを付けない。

## 9. 自動の実ブラウザー・実MiniStack試験

手順8のビルドとインストール済みChromeが必要。検出できない場合はDAY12_CHROME_PATHへChrome実行ファイルを指定する。

```sh
node scripts/verify_day12_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day12_live.py
```

前者は架空API・本番Next.js・一時Chromeで登録、更新、無効化、競合、保存後の応答消失と同じキーでの再送を確認する。後者は実Python API・MiniStackのランダム名sales-manager-test-day12-*テーブルを使い、ブラウザー操作後にAPIの値・版と照合する。開発モードの一覧・登録も専用作業コピーで確認する。前者はcheck_count=15、後者の最終出力はcheck_count=14（ブラウザー分は13）。専用ポートと作成したテーブル・サーバー・Chrome・作業コピーだけを片付ける。手動のA/BやMiniStack、day12-reviewテーブルは停止・削除しない。

結果と画像はそれぞれ.cache/day12-web/、.cache/day12-live/browser/、実環境全体の結果は.cache/day12-live/result.json。Tracebackやエラーで終了したら失敗であり、過去の成功ファイルを今回の結果にしない。

## 10. ターミナルBを本番モードで確認

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

**Bではdevではなくstartを実行する。AのAPIとMiniStackは引き続き必要。** 同じURLで商品登録・編集を確認する。startは手順8のビルドを読み、AWSへ配備する操作ではない。終了時はA/BをそれぞれCtrl+C。今回MiniStackを起動した場合だけ、他の利用を確認して通常のcompose downを使う。ボリュームを削除しない。
