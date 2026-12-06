# 【Day 17】売上CSVを出力してS3へ保存する：文字コード・再送・ダウンロードの検証

シリーズ：**Next.js・Python・MiniStack・AWSで作る売上管理システム**

公開予定：2026年12月17日（日本時間）。開発・レビューとQiita公開は別に管理します。

## はじめに

Day 16では、期間・商品を選んで売上を確認するダッシュボードを作りました。今回は、その条件の売上明細をCSVへ出力し、MiniStackのS3に保存してダウンロードできるようにします。

CSVは一覧の文字列をカンマでつなげるだけでは済みません。日本語、商品名に含まれるカンマ・引用符・改行、表計算ソフトで数式として扱われる文字列を考慮します。また、生成結果を受け取れずに再試行しても、最初の出力を取り出せるようにします。

## この記事の到達点

- 集計と同じ期間・商品・有効状態で明細を選ぶ
- BOM付きUTF-8のCSVを生成し、MiniStackのS3へ保存する
- 同じ要求の再送と、新しい時点の再出力を区別する
- サイズ・ハッシュを照合してブラウザーから取得する

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)、[Day 16完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day16)を参照してください。今回のday17タグはレビュー・PRマージ後に作成する予定です。この記事内のday17参照先は現時点では未作成で、Qiita公開前に有効性を確認します。

確認環境はmacOS arm64、Node.js 24.22.2 / npm 11.19.1、Next.js 16.4.6 / React 19.3.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33、Boto3 / Botocore 1.43.121です。依存関係とロックファイルは変更していません。公式資料は2026年12月6日に確認し、Next.jsは採用版に同梱された資料も読みました。

## 1. 集計とCSVで明細の選び方を共通にする

CSV側で独立した検索処理を書くと、画面では取消済みを除いているのにCSVには残る、といった差が生まれます。Day 15の集計処理から、次の選別をReportReader.selected_salesへ切り出しました。

- 店舗と計上日をキーに、期間の両端を含めてQueryする
- 保存された売上と明細の整合性を確認する
- 訂正後の最新版を読み、confirmedだけを選ぶ
- 商品条件を売上全体ではなく各明細へ適用する
- 同じ売上IDの二重出現や処理予算超過では途中結果を返さない

集計とCSVが、この同じ処理を使います。商品マスタの現在名・現在価格を過去明細へ当て直さず、取引時の値を出力します。

今回の範囲は1〜366日、最大10,000明細・2MiBです。空結果でも列名だけのCSVを生成し、0円の有効売上は件数・数量に含めます。日別/月別はグラフの集計単位なので、CSVには期間と商品だけを送ります。

## 2. CSVの形式を決める

1行を1売上明細とし、次の12列にしました。

```text
sale_id,sale_version,sale_date,line_id,line_no,product_id,product_code,product_name,unit_price_yen,quantity,line_amount_yen,currency
```

売上全体の合計を各行へ繰り返すと、合算したときに二重計上しやすくなります。CSVは明細金額を出し、出力情報に全体の税込金額・売上件数・数量を記録します。

Python標準のcsv.writerを使い、UTF-8のBOM付き、CRLF、全項目を引用する形式にしました。[Python 3.14のcsv資料](https://docs.python.org/3.14/library/csv.html)

```python
cell = io.StringIO(newline="")
writer = csv.writer(cell, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
```

BOMはファイル先頭へ一度だけ付けます。税込単価・数量・明細金額は整数のまま出し、端数処理は追加しません。カンマ・引用符・改行を手作業で置換して列を組み立てず、CSVライターに任せます。

### 引用と数式対策を分ける

CSVの引用が正しくても、表計算ソフトがセルを数式として読む問題は別に残ります。[OWASPのCSV Injection資料](https://owasp.org/www-community/attacks/CSV_Injection)

今回の文字列列では、先頭の空白や制御・書式文字を考慮し、数式の候補にはアポストロフィを付けます。全角などの互換文字はNFKCで**判定だけ**行い、実際の名称を正規化して書き換えません。[Pythonのunicodedata資料](https://docs.python.org/3.14/library/unicodedata.html)

```text
元の商品名：=SUM(1,2)"紅茶
CSVから読み取る文字列：'=SUM(1,2)"紅茶
```

金額列の1430を文字列用の接頭辞付きへ変えることはしません。検証では全角の数式候補、空白や不可視文字、引用符・改行・絵文字も確認しました。Excel/LibreOfficeの実機操作、編集・再保存・再読込後の挙動は未検証で、今回の変換をあらゆる表計算ソフトでの安全性の保証とは扱いません。

## 3. 上限付きの同期生成にする

Day 4のAPI案は非同期ジョブでした。今回は処理範囲を制限して同期生成し、CSVの保存と出力情報の確定後に201を返す方式へ具体化しました。バックグラウンドワーカーは追加していません。API仕様YAMLも更新しています。

| API | 内容 |
| --- | --- |
| POST /exports/sales | 条件とIdempotency-KeyからCSVを生成・保存し、201で出力情報を返す |
| GET /exports/{job_id} | 条件、金額・件数・数量、ファイル名・サイズ・ハッシュ・期限を取得 |
| GET /exports/{job_id}/download | 保存済みCSVを検証して配信する |

出力情報の型名ExportJobとjob_idは引き継ぎますが、成功状態はcompletedだけです。失敗時に「作成途中のCSV」をダウンロード可能にはしません。

完了から24時間を取得可能期間とし、期限後は410 EXPORT_EXPIREDを返します。これはS3の自動削除期限ではありません。取得期限と保存データの清掃は分けて管理します。

## 4. S3のファイルとDynamoDBの記録を確定する

S3への保存とDynamoDBの更新を、一つのトランザクションにすることはできません。次の順序で処理します。

1. 最初の成功結果が記録済みなら再送する。
2. 上限内でCSVを生成する。
3. サーバーが指定した、試行ごとに異なるS3キーへ保存する。
4. 出力情報と最初の応答をDynamoDBの2項目トランザクションで確定する。
5. 競合に負けたと確認できた試行は、自分のS3オブジェクトだけを削除して確定済みの結果を返す。

S3にはSDKのPutObjectでバイト列とContent-Type等を保存します。[Boto3のPutObject資料](https://docs.aws.amazon.com/boto3/latest/reference/services/s3/client/put_object.html)

### 成否が分からないファイルは消さない

DynamoDBが成功していても、応答だけを受け取れなかった可能性があります。そのときS3ファイルを消すと、成功済みの出力を壊してしまいます。

まず最初の結果を再読込し、それでも確認できない場合はエラーを返してオブジェクトを残します。未参照のオブジェクトや、削除に失敗したオブジェクトが残る可能性があります。今回「S3とDynamoDBが完全に原子的」とは扱わず、定期清掃・保持期間の運用はDay 24の課題として残します。

## 5. 同じ要求の再送と、再出力を分ける

同じ要求キー・同じ条件なら、最初の出力情報を返します。CSVを再生成せず、取得期限も延ばしません。同じキーで条件を変えた場合は409です。

出力後に売上を訂正しても、既存のCSVは変更しません。最新データを含める場合は「新しく出力する」を選び、新しい要求キーを使います。

画面では二重クリックを一つの送信に抑え、通信結果が分からない場合に同じキー・本文で再試行します。ページの再読込や条件変更をまたぐ要求キーの永続保存は、今回の範囲に含めません。

画面の集計取得後に売上が変更され、CSVの金額・件数・数量が異なる場合は、再取得を促すメッセージを出します。ただし、値が一致しても複数要求全体の同一時点性を保証するものではありません。

## 6. API経由でダウンロードする

今回はS3の署名付きURLを使わず、API経由で取得します。署名付きURLは期限付きでアクセスを渡せる仕組みですが、今回はバケットや署名情報をブラウザーへ渡さない構成にしました。[AWSの署名付きURL資料](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

ブラウザーは同一originのNext.js Route Handlerへ要求し、Next.jsがPythonへ接続します。[Next.jsのRoute Handler資料](https://nextjs.org/docs/app/api-reference/file-conventions/route)

- 出力IDを使う固定APIパスだけを呼ぶ。応答中の任意URLを追わない
- 店舗・操作者に属する出力情報から、サーバーが保存先を選ぶ
- サイズ・SHA-256・BOMを確認して添付ファイルとして配信する
- ファイル名はUUIDから作り、no-storeとnosniffを付ける
- Cookie・AuthorizationやS3の資格情報を転送・公開しない

現在の操作者はlocal-admin固定で、実ユーザーの認証はDay 19以降です。業務APIはlocal/test専用で、awsモードをSDK生成前に拒否します。MiniStackでの検証を、実AWSのIAM・バケットポリシーの検証と同じには扱いません。

## 7. 手元で動かす

詳細と各コマンドの意味は[Day 17の手順書](https://github.com/hirolisberger/sales-manager-dashboard/blob/day17/docs/DAY17_COMMANDS.md)へまとめています。このタグ参照は作成予定です。

すべてsales-manager-dashboard/で実行します。導入済み環境で、各ターミナルに次を設定します。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

CでMiniStackと専用の架空データを準備します。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day17_exports.py --prepare-review
```

専用テーブル・バケットはsales-manager-test-day17-reviewです。存在する場合は既存データを保持し、再投入しません。

AでAPIを起動し、そのまま動かします。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day17-review \
  S3_EXPORT_BUCKET=sales-manager-test-day17-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

BでNext.jsを起動します。前DayのA/Bが動いていれば、それぞれ停止して上の設定へ合わせます。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

ブラウザーで `http://127.0.0.1:3000/exports?start_date=2025-12-31&end_date=2026-01-03` を開き、「CSVを作成して保存」「CSVをダウンロード」の順に操作します。ダッシュボードの同じ期間からも出力できます。

| 確認 | 期待値 |
| --- | --- |
| 全商品 | 4明細・3件・数量4・税込1,430円 |
| コーヒー | 税込1,100円 |
| 紅茶 | 1明細・1件・数量1・税込330円 |
| 期間外で売上なし | 列名のみ、0明細・0件・数量0・0円 |
| 2026-01-03だけ | 0円でも有効な1明細・1件・数量1 |

CSVの内容は表計算ソフトの表示だけに頼らず、Pythonのcsv.DictReaderと整数計算でも照合します。手順書にはAPIのcurl、ハッシュ確認、同じ要求の再送まで掲載しました。

## 今回の検証結果

入力・選別・CSVの文字列処理、再送・競合・成否不明・期限・ファイル改変、同一originとSDKの接続境界を単体テストで確認しました。Node468件、Python509件、API仕様6グループ、本番ビルド、TypeScript、Biome、Ruffが成功しました。実API・MiniStackのCSV検証9項目、擬似APIの本番Chrome19項目、実接続の本番Chromeと開発モード計13項目も成功しています。件数と実行結果は[レビュー記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day17/docs/DAY17_REVIEW.md)へ残します。このリンクもタグ作成後、公開前に確認します。

ブラウザー検証では実際にCSVを保存し、BOM、4明細の合計、取引時の名称、数式対策した文字列を読み取ります。擬似APIでは通信失敗・期限経過・改変応答も確認し、実MiniStackではS3とDynamoDBを通した生成・取得を確認します。

Bのdevだけを停止し、本番ビルドを作ってから、次を独立したコマンドとして実行します。

```sh
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day17_exports.py
node scripts/verify_day17_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day17_live.py
```

Pythonの2本はMiniStackが必要で、AのAPIは不要です。専用の実API・テーブル・バケットを自分で用意します。Nodeの1本は擬似APIなのでMiniStack不要です。ブラウザー検証はGoogle Chromeを使用し、プロファイルと保存先を隔離します。各スクリプトは自分の一時資源だけを片付け、手動確認用データや既存MiniStackを保持します。

### 今回の確認で気を付けた点

- 空結果でもCSVのヘッダーを出し、通信エラーを0明細の成功にしない
- 商品ごとの明細だけを出し、売上全体額を繰り返し加算しない
- HTTP圧縮でContent-Lengthが省略される場合も、展開後の実バイト数とハッシュで照合する
- 生成日時は文字列の大小ではなく日時として比較し、秒境界の小数部分もテストする
- 24時間の取得期限と、S3に保存しておく期間を混同しない

実AWS/IAM・認証・配備、負荷・費用、Excel/LibreOffice、他ブラウザーの実機操作、定期清掃は未検証です。

## まとめと次回

集計と同じ選別で売上明細をCSVにし、MiniStackのS3へ保存して取得できるようにしました。文字コードと引用、数式候補の扱い、同じ要求の再送、保存後の不変性を検証しています。

Day 17の実装と記事はレビュー対象です。承認・PRマージ後、別途の開始指示を受けてDay 18のCSV取り込みへ進みます。Qiitaへの投稿・更新は別途の許可で行います。
