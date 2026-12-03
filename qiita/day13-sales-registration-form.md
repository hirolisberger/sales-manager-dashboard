# 【Day 13】売上登録フォームを作る：明細入力から金額確認まで

シリーズ：**Next.js・Python・AWSで作る売上管理システム**

公開予定：2026年12月13日（日本時間）。開発・レビューとQiitaへの公開は別に管理します。

前回は[Day 12：商品管理画面](https://github.com/hirolisberger/sales-manager-dashboard/blob/day12/qiita/day12-product-management-ui.md)を作りました。今回は、登録済みの商品を使って売上を入力する画面を追加します。ローカルAWS環境はDay 3で採用したMiniStackです。

## この記事の到達点

- 計上日と複数の商品明細を入力できる
- 税込実売単価と数量から明細金額・合計を確認できる
- 既存のPython APIへ登録し、保存した結果を表示できる
- 保存結果が不明な場合に、同じ内容で再送できる

完成版は[day13タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day13)で共有する予定です。レビュー承認・PRマージ後に作成するため、現時点では未作成です。公開前に参照先を確認します。詳しい[画面仕様](https://github.com/hirolisberger/sales-manager-dashboard/blob/day13/docs/SALE_UI.md)、[コマンド解説](https://github.com/hirolisberger/sales-manager-dashboard/blob/day13/docs/DAY13_COMMANDS.md)、[検証記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day13/docs/DAY13_REVIEW.md)も同じタグに含める予定です。

## 1. 画面と保存処理をつなぐ

Day 8で作ったPOST /salesを利用します。今回Python APIや保存設計を変更せず、Next.jsに/sales/newと/api/salesを追加しました。

```text
商品候補：Next.jsのServer Component → Pythonの商品API
売上登録：ブラウザー → 同一originの/api/sales → PythonのPOST /sales → MiniStack
```

商品候補の取得はサーバー側で行い、フォーム操作はClient Componentにまとめます。Route Handlerは固定したAPIへの中継に使います。[Next.js公式のRoute Handler資料](https://nextjs.org/docs/app/api-reference/file-conventions/route)

API_BASE_URLはサーバー側だけの設定です。ブラウザーへAWSの資格情報を渡したり、ブラウザーが指定した任意のURLへ転送したりする構成にはしません。認証前のlocal/test向けなので、Next.jsとPythonはloopbackで起動します。実AWSへの配置と認証は後続Dayで扱います。

## 2. 計上日と商品明細を入力する

フォームは計上日と1〜50件の明細で構成します。

| 項目 | 入力ルール |
| --- | --- |
| 計上日 | 日本時間の本日以前の実在する日付。過去日の登録も可 |
| 商品 | 現在有効な商品から選択 |
| 税込実売単価 | 0〜9,999,999円の整数 |
| 数量 | 1〜9,999の整数 |
| 合計 | 9,999,999,999円以下 |

商品を選ぶと標準単価を初期表示し、実際に販売した単価へ変更できるようにしました。同じ商品を異なる単価で販売する場合など、同じ商品を複数行に指定することもできます。

明細を追加・削除しても、他の明細の入力を取り違えないよう、配列の添字とは別に安定した行キーを保持します。最後の1行は削除できず、50行に達すると追加ボタンを無効にします。

本日の値はサーバーでAsia/Tokyoとして求め、フォームへ渡します。ブラウザーとサーバーで別々に現在日を求めると、タイムゾーンや日付境界によって値がずれるためです。日付をまたいで開いたままの場合、新しい本日を使うには再読込します。

## 3. 小数を丸めず、整数として検証する

550.5円や数量1.5を入力したらエラーにします。指数表記、符号、カンマ、全角数字、余分な先頭ゼロも受け入れません。空欄を0に暗黙変換しないよう、文字列の形と範囲を検証してから値を使います。

画面の計算は次の考え方です。

```ts
const amount = BigInt(priceText) * BigInt(quantityText);
const total = amounts.reduce((sum, value) => sum + value, 0n);
```

これは検証後の文字列を使う計算部分の抜粋です。実装では未入力の明細がある場合、「入力後に表示」と区別します。BigIntは整数を扱う型で、Numberとの混在演算や、そのままのJSON化には注意が必要です。[MDNのBigInt資料](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt)

今回の最大金額はNumberでも正確に表せる安全な整数の範囲内ですが、計算を整数として扱う意図を明確にするため、プレビューにはBigIntを使いました。TypeScriptのtargetもES2020へ変更しています。

Pythonへ送るJSONは、計上日と検証済みの単価・数量だけです。画面で計算した合計をそのまま保存しません。

```json
{
  "sale_date": "2026-01-01",
  "lines": [
    { "product_id": "00000000-0000-4000-8000-000000000001", "unit_price_yen": 550, "quantity": 2 },
    { "product_id": "00000000-0000-4000-8000-000000000002", "unit_price_yen": 330, "quantity": 1 }
  ]
}
```

IDは説明用です。実行時は登録済み商品のIDを使います。保存する金額はPython APIが税込整数円で再計算します。上の例ならコーヒー1,100円、紅茶330円、合計1,430円です。

## 4. 商品候補を途中で切らない

最初の100件だけ表示すると、101件目以降の商品を登録に使えません。そこでis_active=true、limit=100で次ページを読み、候補をそろえてからフォームを表示します。

無制限には読まず、有効商品1,000件・11ページ・全体10秒を上限としました。最後の空ページを読む場合もあるため、ページ数には1ページ余裕を持たせています。超過、重複、循環カーソルを検出した場合は、途中までの候補で入力を始めず、取得し直しを案内します。

商品0件なら商品登録へ案内し、通信失敗なら取得失敗を表示します。複数ページ間の同時更新について、同じ時点の全商品を取得できる保証はありません。

## 5. 二重送信と、保存結果が分からない場合を扱う

ボタンを二度押さない制御だけでは、保存後に応答だけ届かなかった場合へ対応できません。Day 8のIdempotency-Keyを画面から使います。

1. 初回送信でUUIDのキーを発行し、本文とセットで保持する。
2. 送信中は編集と連続送信を止める。
3. 明確な入力エラーなら入力を保持し、修正後は新しいキーで送る。
4. 切断・タイムアウト・5xxなどで結果が不明なら入力を固定する。
5. 「同じ内容で再送」で、同じキー・同じ本文を送る。

自動再送はしません。APIへの通信は5秒、ブラウザーから中継への通信は10秒で待機を打ち切ります。成功時は201、ETag、再送ヘッダー、明細順、要求した単価・数量と合計まで確認します。不正な成功応答も、保存結果が不明な場合として扱います。

再送で返された保存済み結果には、その旨を表示します。保存時の商品コード・名称と金額を表示するため、その後の商品改名だけで登録結果の表示が変わることはありません。ただし、再送結果は登録時点の記録で、その後の訂正・取消を反映した最新詳細ではありません。

要求キーと本文は、開いているフォームのメモリーに保持する方式です。タブを閉じたり再読込したりすると引き継げないため、結果不明の間は画面を開いたまま再送する案内を表示しました。

## 6. 商品が無効になった場合と安全なエラー表示

フォームを開いた後に商品が無効になった場合、登録APIが拒否します。入力を保持して理由を表示し、商品候補を更新するボタンを出します。更新では入力がクリアされるため、その案内も付けています。

商品名を別タブで変更しただけで、必ずPRODUCT_CHANGEDになるわけではありません。フォームの商品版は送っておらず、登録処理が現在の商品を読みます。PRODUCT_CHANGEDは、バックエンドの読取から保存までの間に更新された場合の検出です。

中継ではOriginと公開Host、JSON本文のサイズ・型、キーの形式を確認します。APIの内部エラー本文や接続先は画面へ表示せず、既知のエラーコードから作る説明と確認IDを表示します。このOrigin確認は認証や権限制御を置き換えるものではありません。

## 7. ローカルで動かす

Day 12までの環境を導入済みとし、すべてsales-manager-dashboard/から実行します。新規の導入と各指定の意味は、前述のコマンド解説にまとめています。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
docker compose --env-file /dev/null -f compose.yaml up -d --wait
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day13-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-data --env-file apps/api/.env.example init
```

ターミナルAでAPIを起動し、そのまま動かしておきます。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day13-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

ターミナルBでも同じルートとPATHを使い、画面を起動します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

http://127.0.0.1:3000/sales/newを開きます。新しい確認用テーブルには商品がないため、商品登録からコーヒー550円と紅茶330円を登録してください。売上入力で2026-01-01、コーヒー2個、紅茶1個を登録し、1,430円の完了表示を確認できます。

## 8. 検証した結果

```sh
npm --prefix apps/web run test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
node scripts/verify_day13_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day13_live.py
```

ビルド前にBをCtrl+Cで停止します。AとMiniStackは動かしたままです。ブラウザー試験にはインストール済みGoogle Chromeを使います。

| 検証 | 結果 |
| --- | --- |
| Node標準テスト | 246件成功。既存131件＋追加115件 |
| Biome・型検査・本番ビルド | 成功 |
| 架空API＋本番Next.js＋Chrome | 14項目成功 |
| 実Python API＋MiniStack | ブラウザー10項目＋隔離した開発モード1項目、計11項目成功 |
| 既存Pythonテスト | 337件成功 |
| 既存商品画面のブラウザー回帰 | 15項目成功 |

日付境界、整数入力、50明細、合計上限のちょうど内側・外側、応答の不整合、中継の境界を単体テストで確認しました。実ブラウザーでは104件の有効商品を候補へ取得し、2明細1,430円の保存、無効化後の拒否、画面幅390pxも確認しています。実APIでは開発モードから0円の登録も確認しました。

保存後に応答だけ切れる状況と503後の再送は、架空APIで再現しています。実MiniStackで通信障害を起こして確認した結果と混同しないよう、検証記録を分けました。専用テーブル・サーバー・Chrome・開発用作業コピーは終了時に片付け、既存のMiniStackとデータは保持しました。

本番モードを手元で確認する場合は、Bの停止後にビルドしてから次を実行します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

このときもAとMiniStackは必要です。devとstartで同じAPIを指定すれば同じ保存先を使います。startはAWSへ配備する操作ではありません。

## つまずいた点と残っている範囲

BigIntリテラルを使うためtargetをES2020へ変更した後、古いTypeScriptの増分キャッシュに以前のエラーが残りました。apps/web/tsconfig.tsbuildinfoだけを削除し、型検査を再実行して解消しています。

売上の一覧・詳細・訂正画面、認証、AWS配備、負荷試験、他ブラウザー、画面を閉じた後の再送再開は今回の範囲外です。実AWSとMiniStackが同じ挙動を保証するとも扱いません。

## 今回作ったものと次回

商品選択から金額確認、登録結果の表示までをつなぎました。計算プレビューと保存する金額の確定を分け、結果不明の場合は同じ要求を再送できるようにしています。

次のDay 14では、売上を検索して詳細を見る画面へ進む予定です。Day 13の実装とこの記事のレビュー承認・マージ後、開始指示を受けて着手します。Qiitaへの投稿は別途の指示で行います。

使用版：Node.js 24.22.2、Next.js 16.4.6、React 19.3.1、TypeScript 6.0.3、Python 3.14.9、MiniStack 1.5.33。公式資料確認：2026-12-03。実装前に採用版に同梱されたNext.jsドキュメントも確認しました。
