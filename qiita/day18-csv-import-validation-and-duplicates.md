# 【Day 18】CSVで売上を取り込む：行単位の検証と重複対策

シリーズ：**Next.js・Python・MiniStack・AWSで作る売上管理システム**

公開予定：2026年12月18日（日本時間）。開発・レビューとQiita公開は別に管理しています。

## はじめに

Day 17では、売上明細をCSVへ出力してMiniStackのS3へ保存しました。今回は反対に、CSVから売上を登録します。

取り込みでは、不正な行を見つけるだけでなく「正常な行だけ先に保存してよいか」「同じファイルをもう一度送ったらどうするか」を決める必要があります。今回は小規模店舗向けに量を制限し、全行を検証してから新規分を一括登録する方式にしました。エラーが一つでもあれば、そのファイルの新規売上は保存しません。

## この記事の到達点

- 取込用CSVの列・文字コード・上限を決める
- ファイルを保存する前に行・列ごとのエラーを表示する
- 売上・履歴・重複防止情報を一つのトランザクションで保存する
- 通信の再試行と、別の要求で同じCSVを取り込む場合の重複を防ぐ
- ブラウザーから検証・確認・一括登録を操作する

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)、[Day 17完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day17)を参照してください。[Day 18完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day18)はレビュー・PRマージ後に作成する予定のタグです。現時点では未作成で、Qiita公開前にリンクを確認します。

確認環境はmacOS arm64、Node.js 24.22.2 / npm 11.19.1、Next.js 16.4.6 / React 19.3.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33、Boto3 / Botocore 1.43.121です。依存関係とロックファイルは変更していません。公式資料は2026年12月7日に確認し、Next.jsの採用版に同梱された資料も読みました。

## 1. 取り込み専用の5列にする

取込形式は次のとおりです。商品コードCOFFEEとTEAが登録済みで、有効であることを前提にします。

```csv
external_sale_id,sale_date,product_code,unit_price_yen,quantity
SAMPLE-001,2026-01-01,COFFEE,550,2
SAMPLE-001,2026-01-01,TEA,330,1
SAMPLE-002,2026-01-02,COFFEE,550,1
```

同じexternal_sale_idの行を一つの売上へまとめます。この例はSAMPLE-001が1,430円、SAMPLE-002が550円で、2売上・3明細・1,980円・数量4です。計上日は日本時間の本日以前で、同じ売上の行では同じ日付を使います。

Day 17の出力CSVには売上ID、版番号、取引時の商品名など12列があります。今回は取込元の売上IDで重複を防ぎ、現在の商品コードから保存時の商品名を決めるため、別のテンプレートにしました。出力CSVをそのまま戻す機能ではありません。

文字コードはUTF-8で、BOMあり・なしを受け付けます。税込単価は0〜9,999,999円、数量は1〜9,999の半角整数です。小数、指数表現、先頭ゼロ付きの数値、全角数字は変換せずエラーにします。空白の自動除去もしません。税込金額はAPIが整数で再計算します。

## 2. CSVは文字列のsplitではなく、専用のパーサーで読む

引用符内のカンマや改行を考慮し、Python標準のcsv.readerを使います。[Pythonのcsv公式資料](https://docs.python.org/3.14/library/csv.html)

```python
reader = csv.reader(
    io.StringIO(text.removeprefix("\ufeff"), newline=""),
    strict=True,
)
```

ヘッダーと列順を先に確認し、各レコードの列数、ID、日付、商品コード、単価、数量を検証します。エラーは固定のメッセージと行・列で返し、入力本文や内部エラーをそのまま表示しません。

```json
{
  "row": 3,
  "column": "unit_price_yen",
  "code": "INVALID_INTEGER",
  "message": "税込単価は0〜9999999、数量は1〜9999の半角整数です。"
}
```

rowはヘッダーを1行目としたCSVのレコード番号です。引用符内の改行は別レコードに数えません。エラーは先頭50件までにし、続きがある場合はerrors_truncatedで知らせます。不正なファイルの合計は0にして、不完全な集計値を正常な値として表示しません。

## 3. 「検証」と「登録」を分ける

APIは二つ追加しました。API仕様書は引き続きOpenAPI YAMLを正本としています。

| API | 役割 |
| --- | --- |
| POST /imports/sales/preview | CSVを検証し、エラー・新規/登録済み件数・金額を返す。保存しない |
| POST /imports/sales | CSV本文とpreview_hashを受け取り、再検証して一括登録する |

事前検証は、CSVに入力エラーがある場合も200でvalid=falseを返します。通信失敗と入力ミスを分けて画面に表示できます。登録APIに不正なCSVを直接送った場合は422 CSV_INVALIDです。

検証が成功すると、CSVのSHA-256と解析結果・商品・登録済み情報からpreview_hashを計算します。登録時にも同じ処理を行い、商品名・版・有効状態や重複情報が変わっていれば409 PREVIEW_CHANGEDを返します。検証後に商品が無効化されたのに、そのまま売上を登録することを防ぐためです。

このハッシュは認証情報ではありません。誰が取り込めるかの認証・権限確認はDay 19以降に実装します。

## 4. 保存を一回のトランザクションに収める

最初から大量ファイルを扱わず、今回は64KiB・20明細・5売上までに制限しました。新規売上ごとに、次の4項目を保存します。

1. 売上の最新版CURRENT
2. 登録履歴REV#1
3. 日付別検索用のコピー
4. 取込元売上IDと売上IDの対応

さらに各商品の版・有効状態を確認し、要求キーと最初の応答を保存します。最大の場合でも、5売上×4項目＋20商品の確認＋応答記録1項目＝41操作です。

これらを一つのDynamoDB TransactWriteItemsに渡します。AWSの仕様では、複数操作をまとめて成功または失敗させられます。今回はMiniStackで保存を検証し、実AWSへの接続は行っていません。[AWSのトランザクション公式資料](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html)

途中まで保存した状態を正常完了とする方式は設けません。保存直前に商品が変わった場合も、条件付き書き込みにより全新規分を失敗させます。売上スナップショットと登録履歴を作る純粋関数は、通常の売上登録と共通にしました。

## 5. 要求キーと取込元IDで二重登録を防ぐ

重複対策は二段階です。

| 場面 | 使う情報と結果 |
| --- | --- |
| 保存できたが応答を受け取れず再試行 | 同じIdempotency-Keyと同じ本文で、最初の結果を返す |
| 別の要求キーで同じファイルを取り込む | 取込元売上IDと内容を照合し、登録済み分は追加しない |
| BOM・改行だけを変えて再取り込み | 明細の業務内容が同じなら追加しない |
| 同じ取込元IDで数量などを変更 | 内容不一致として拒否し、既存売上を上書きしない |

取込元IDの内容確認では、計上日と明細順の商品コード・単価・数量を使います。明細順も含めて同じ内容である必要があります。同じ商品が同じIDで複数行あれば別明細として合計し、行を勝手に削除しません。

取り込み後に売上を訂正・取消した場合も、元のIDを再送して上書き・復活させません。修正には既存の訂正・取消画面を使います。重複を回避するためにIDを変えると別売上になるので、単なる再試行ではIDを変えないことも運用ルールにします。

結果の金額と数量は「今回新しく作成した分だけ」です。全件登録済みなら新規0売上・新規分0円となります。入力全体の明細数・売上数や、元の売上詳細リンクも返します。

## 6. ブラウザーでは確認してから登録する

/importsにファイル選択、検証結果の表、一括登録、結果のリンクを追加しました。処理の流れは次のとおりです。

```mermaid
sequenceDiagram
    participant Browser as ブラウザー
    participant Web as Next.js
    participant API as Python API
    participant DB as MiniStack DynamoDB
    Browser->>Web: CSV本文を検証
    Web->>API: POST preview
    API->>DB: 商品・登録済みIDを読取
    API-->>Browser: 検証結果・金額・preview_hash
    Note over Browser: ユーザーが内容を確認
    Browser->>Web: 一括登録・要求キー
    Web->>API: CSV本文・preview_hash
    API->>DB: 再検証後に一回のトランザクション
    API-->>Browser: 結果・売上詳細リンク
```

ファイルサイズを先に確認し、TextDecoderのfatal:trueで壊れたUTF-8を拒否します。BOMも本文のハッシュに含めるためignoreBOM:trueで保持します。[TextDecoderの資料](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/TextDecoder)

ブラウザーからPython APIやMiniStackへ直接通信せず、同一originのNext.js Route Handlerを通します。ファイル名は送信せず、入力CSVをサーバーのS3やディスクへ保存しません。二重クリックを抑制し、登録結果が不明なときだけ同じ要求キー・本文を保持して再試行できます。再検証やファイル選択は新しい確認の操作として扱います。

## 7. 手元で確認する

プロジェクトルートsales-manager-dashboard/で実行します。依存の導入とコマンドの意味は[操作手順](https://github.com/hirolisberger/sales-manager-dashboard/blob/day18/docs/DAY18_COMMANDS.md)にまとめました。このリンクもday18タグ作成後に有効になります。

各ターミナルでツールを設定します。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

API仕様の検証用パッケージはinfra/local-awsのcontractsグループに分けています。導入と実行の両方でグループを指定します（2026年12月13日に指定漏れを修正）。この検証はMiniStackやAPIの起動なしで実行できます。

```sh
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
```

ターミナルCでMiniStackと確認用商品を準備します。既存のreviewテーブルがあれば上書きしません。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day18_imports.py --prepare-review
```

ターミナルAでAPIを起動し、そのまま維持します。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day18-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

ターミナルBでNext.jsを起動します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

http://127.0.0.1:3000/imports でテンプレートをダウンロードし、検証してから登録します。初回の期待値は新規2売上・3明細・1,980円・数量4です。同じファイルを再検証すると登録済み2売上・新規0売上・0円になります。単価330を330.5へ変えたコピーでは、行3のエラーを表示して登録しません。

自動試験では、BのdevをCtrl+Cで止めてからCで実行します。Aは使わず専用APIを起動し、実試験ではMiniStackを使います。各行は別のコマンドです。

```sh
npm --prefix apps/web run build
node scripts/verify_day18_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day18_imports.py
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day18_live.py
```

今回確認した結果は、Python558件、Node.js502件、MiniStackを通すAPI9項目、模擬APIの本番ブラウザー13項目、実APIの本番ブラウザー10項目と隔離した開発モード1項目です。入力エラー、50件のエラー上限、店舗境界、競合、通信切断後の再送、別キーでの重複防止、取消後の非復活、最大41操作の保存、390px表示を確認しました。静的検証・型チェック・本番ビルド・API仕様の検証結果は[確認記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day18/docs/DAY18_REVIEW.md)へまとめます。

## つまずきと対処

- No module named 'yaml'：PyYAMLはAPI仕様検証用のcontractsグループにあります。uv syncとuv runの両方に--group contractsを付けます。--lockedだけではこのグループは導入されません。
- 商品未登録・無効：コードを確認し、商品管理で先に有効な商品を登録します。
- PREVIEW_CHANGED：検証後に商品や登録済み状態が変わったため、もう一度CSVを検証します。
- 登録結果が不明：IDを変更せず「同じ内容で再試行」を使います。
- devとstartでデータが同じ：同じAPI・テーブルへ接続しているため正常です。startには先に成功したbuildが必要です。
- ページは表示できるが検証が失敗：MiniStack、AのAPI、BのNext.jsがすべて必要です。

## まとめと次回

今回は、CSVを先に検証してから、新規分を一括登録する機能を作りました。小さな上限を設けることで、複数売上・履歴・重複防止情報を一回のトランザクションに収めています。

大量CSV、非同期処理、Shift_JIS、S3への入力保存、実AWSでの動作、表計算ソフトで編集・再保存した場合の操作は未検証・対象外です。現在の操作者はlocal-admin固定で、業務APIはlocal/test専用です。次のDay 19で認証・アクセス制御に取り組む予定ですが、Day 18のレビュー承認と開始指示を待ちます。Qiitaへの投稿は別途の明示的な指示で行います。
