# 【Day 12】商品管理画面を作る：フォームと入力エラーの扱い

シリーズ：**Next.js・Python・AWSで作る売上管理システム**

公開予定：2026年12月12日（日本時間）。開発・レビューとQiitaへの公開は別に管理しています。

## はじめに

Day 11では、Next.jsの共通レイアウトとPython APIへの接続を作りました。今回は、ターミナルから呼んでいた商品APIをブラウザーから操作します。

商品一覧を表示し、商品コード・名称・税込標準単価を入力して登録します。編集画面では名称・価格を変更し、使わなくなった商品を無効化できます。入力の間違いに加えて、保存に成功したか分からない場合や、別の画面で同じ商品が更新された場合も扱います。

## この記事の到達点

- 商品一覧を有効・無効で絞り込み、10件ずつ参照する
- 商品を登録し、名称・税込標準単価・利用状態を編集する
- 欄ごとの入力エラーを表示し、小数を丸めて登録しない
- 二重送信、応答消失後の再送、古い版からの上書きを防ぐ

環境はNode.js 24.22.2 / Next.js 16.4.6 / React 19.3.1 / TypeScript 6.0.3、Python 3.14.9、MiniStack 1.5.33。依存は追加・更新していません。公式資料と同梱Next.jsガイドは2026年11月30日に確認しました。

リポジトリは[sales-manager-dashboard](https://github.com/hirolisberger/sales-manager-dashboard)です。完成版は[day12タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day12)で共有する予定です。レビュー待ち時点ではタグ未作成で、公開前に参照先を確認します。画面仕様・手順・結果は[PRODUCT_UI.md](https://github.com/hirolisberger/sales-manager-dashboard/blob/day12/docs/PRODUCT_UI.md)、[DAY12_COMMANDS.md](https://github.com/hirolisberger/sales-manager-dashboard/blob/day12/docs/DAY12_COMMANDS.md)、[DAY12_REVIEW.md](https://github.com/hirolisberger/sales-manager-dashboard/blob/day12/docs/DAY12_REVIEW.md)へまとめています。

## 1. 参照と変更の入口を分ける

画面の構成は次のとおりです。

| URL | 役割 |
| --- | --- |
| /products | 商品一覧・利用状態の絞り込み・ページ送り |
| /products/new | 新しい商品の登録 |
| /products/{id}/edit | 商品の編集・無効化・再有効化 |

一覧と編集の初期データはServer ComponentsからPython APIへ取得します。入力フォームはClient Componentです。フォームの送信先には、同じNext.js内のRoute Handlerを用意しました。

```text
参照：ブラウザー → Next.jsのページ → Python API → MiniStack
変更：ブラウザー → Next.jsの/api/products → Python API → MiniStack
```

Pythonの接続先はサーバー側のAPI_BASE_URLから読みます。ブラウザーからPythonやMiniStackを直接呼びません。Route HandlerはWeb標準のRequest/Responseを使ってPOSTやPATCHを処理できます。今回は要求キー・更新条件・エラーの応答を明示して扱うために使います。[Next.js公式資料](https://nextjs.org/docs/app/api-reference/file-conventions/route)

```ts
// app/api/products/route.ts
import "server-only";
import { productWrite } from "@/lib/product-proxy";

export async function POST(request: Request) {
  return productWrite(request, undefined, process.env.API_BASE_URL);
}
```

業務ルールと保存の判断は、引き続きPython APIが担当します。今回の実装で認証やAWS配備が完成したわけではありません。Next.js・Pythonともloopbackで起動するローカル開発用です。

## 2. 一覧の条件をURLへ残す

一覧では、すべて・有効・無効を選べます。表示件数は10件固定で、順序はAPIと同じ商品UUID昇順です。名称順や登録順とは限りません。

```text
/products?active=all
/products?active=true
/products?active=false
```

次ページがあるときはAPIのnext_cursorをURLへ渡します。条件を変更するときはカーソルを引き継がず、最初から取得します。カーソルには条件と期限があるため、期限切れやAPI再起動で使えなくなった場合にも最初から取得するリンクを出します。

「無効な商品が0件」と「APIへ接続できない」は別の表示です。0件で通信失敗のメッセージを出さないようにしました。複数ページを読む間の同一時点の状態は保証しません。

## 3. 金額は文字列の段階で確認する

税込標準単価の入力は、最初は文字列で受け取ります。Numberへ変換する前に表記を確認します。

```ts
if (!/^(0|[1-9][0-9]{0,6})$/.test(price)) {
  errors.price =
    "0〜9,999,999の整数円で入力してください。小数・符号・指数表記は使えません。";
}
```

550.5、1e3、1,000、全角数字や先頭ゼロは、このフォームでは拒否します。550.5円を551円に丸めたり、空欄を0円に変換したりしません。0円自体は有効な単価です。

商品名は空白だけでない1〜100文字。JavaScriptの文字列lengthではなくコードポイント数で数え、Python側の文字数制限とそろえます。前後の空白は勝手に削除しません。商品コードは大文字英数字で始まる1〜32文字とし、以降は英数字・ハイフン・アンダースコアを許可します。

フォームではラベルの下へ具体的なエラーを表示し、aria-invalidと説明の参照を付けます。Next.jsの中継側もJSONの型・項目・上限を確認します。画面だけを検証してAPIを素通りさせる構成にはしません。

## 4. 保存中の操作を止め、要求キーを保つ

保存ボタンを押すと入力欄とボタンを無効にします。同時にrefでも処理中を確認し、Reactの再描画前に連続操作が来ても送信を重ねません。

初回送信でcrypto.randomUUID()から要求キーを一つ作ります。[MDNのrandomUUID資料](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/randomUUID)

```text
新しい保存操作：新しいIdempotency-Key
保存結果が分からない場合の再送：同じキー・同じ本文・同じIf-Match
```

通信失敗は「保存されなかった」とは限りません。DBへの保存後に応答だけが失われることもあります。この場合は入力を固定し、「同じ内容で再送」を表示します。自動では再送しません。

要求キーは、開いているフォームのメモリーで保持します。再読込やタブの終了をまたいだ再開には未対応です。結果が不明な間は同じ画面で再送します。閉じてしまった場合は、商品コードで登録済みかを確認してから再開します。

## 5. 別の画面で更新された商品を上書きしない

編集の初期表示では、商品とETagを一緒に取得します。保存時にはそのETagをIf-MatchとしてPython APIへ渡します。

```text
タブA：版1を取得 → 保存成功、版2になる
タブB：版1のまま保存 → 412 VERSION_CONFLICT
```

競合した側は自動で上書きせず、「最新の商品を読み直す」を表示します。取得し直した内容を見て、必要な編集をやり直します。フォームで版番号を増やす処理は設けません。

また、要求キーによる再送応答は「最初に成功したときの商品」です。その後にも編集されている可能性があるため、保存成功後は一覧を改めてGETし、応答の商品を現在値としてそのまま使いません。

## 6. 無効化は削除と分ける

コードは編集不可です。名称・標準単価に加え、利用状態を無効へ変更できます。保存前には、無効化することを画面に表示します。

商品を無効にしても過去の売上明細は残り、同じ商品を再び有効にできます。無効化したコードを別商品の登録に再利用することはできません。過去売上の名称や価格は取引時のスナップショットなので、標準単価を変更しても書き換わりません。

## 7. APIの内部情報をそのまま表示しない

重複コードや更新競合は、既知のエラーコードから画面用の文言へ変換します。例外本文・接続先・スタックは表示しません。確認用に、UUID形式の要求IDだけを残します。

書き込みの中継では、ブラウザーのOriginと公開Hostを比較し、loopbackと同一originだけを許可します。任意の接続先や操作者などは転送しません。[Originヘッダーの説明](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin)

実ブラウザー試験では、Next.js内部ワーカーのURLをそのまま比較すると、内部ポートとブラウザーのポートの違いで正しい送信まで拒否する問題が見つかりました。公開HostとOriginの組み合わせを確認するよう修正し、内部ポートが異なる場合の回帰テストを加えました。これは認証の実装を置き換えるものではありません。

## 8. 手元で動かす

プロジェクトルートで付属ツールのPATHとキャッシュを設定します。導入済みならci/syncは省略できます。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
docker compose --env-file /dev/null -f compose.yaml up -d --wait
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day12-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-data --env-file apps/api/.env.example init
```

ターミナルAでPython APIを起動します。専用テーブルを使い、既存の商品は消しません。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day12-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

別のターミナルBでも同じプロジェクトルートとPATHを設定し、画面を起動します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

http://127.0.0.1:3000/productsを開き、商品登録・編集・無効化を確認します。**画面を使う間は、AのPython APIとMiniStackを起動したままにします。** コマンドの各指定、競合の再現、APIでの値の確認、本番モードへの切り替え、停止方法はDAY12_COMMANDS.mdへまとめました。

## 9. 検証したこと

開発／本番のNext.jsを止めてビルドし、自動検証を実行します。APIとMiniStackは起動していてかまいません。

```sh
npm --prefix apps/web run test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
node scripts/verify_day12_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day12_live.py
```

Node標準テスト131件、Biome、型確認、本番ビルドを確認しました。Python APIとDay 11検証ツールの回帰確認は337件です。

架空APIを使った実Chrome試験は15項目。保存後の応答消失を再現し、同じキー・本文で再送され、商品が1件だけであることを確認しました。MiniStackを使う試験では、ブラウザーからの登録・編集・無効化・再有効化と、保存された値・版、更新競合を照合します。本番ブラウザーの13項目と、隔離した開発モードの一覧・登録の1項目、計14項目に成功しました。実行結果と制限はDAY12_REVIEW.mdに残します。

試験は専用ポート・一時Chromeプロファイル・専用テーブルを使います。既存の開発サーバーやMiniStackは止めず、自分で作ったテーブルとサーバーだけを片付けます。390pxと1365pxの表示を確認し、ブラウザーからPythonへの直接通信とJavaScript例外がないことも検査しました。

実AWS、認証後の権限、他のブラウザー、セッションをまたぐ再送、実サービスの負荷は未検証です。

## まとめと次回

商品APIを画面から操作できるようになりました。入力エラーを分かる場所へ表示し、通信結果が不明なときと、更新が拒否されたときの次の操作を分けました。

この画面・記事・検証結果をレビューしてから、次回は売上登録フォームへ進みます。Day 12はレビュー待ちで、Day 13には自動的に進みません。Qiitaの投稿・予約・公開は別の明示的な指示を待ちます。
