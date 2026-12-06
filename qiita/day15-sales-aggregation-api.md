# 【Day 15】日別・月別・商品別の集計APIを作る：訂正・取消と件数の数え方

シリーズ：**Next.js・Python・AWSで作る売上管理システム**

公開予定：2026年12月15日（日本時間）。開発・レビューとQiitaへの公開は別に管理します。

## はじめに

[Day 14](https://github.com/hirolisberger/sales-manager-dashboard/blob/day14/qiita/day14-sales-management-ui.md)では、売上の検索・詳細・訂正・取消を画面で操作できるようにしました。今回は有効な売上を日別・月別・商品別に集計するAPIを追加します。

計算するだけなら足し算ですが、対象の版、取消、商品条件、件数の意味をそろえる必要があります。今回はPython側のAPIとテストを作り、ダッシュボードの画面はDay 16へ分けます。ローカルAWS環境はMiniStackです。

## この記事の到達点と前提

- 指定期間を日別・月別・商品別に集計できる
- 訂正後の最新版だけを使い、取消済みを除外できる
- 同じ商品の複数明細と、複数商品を含む売上の件数を正しく数える
- 空の日付を0で補い、処理上限に達したら途中結果を返さない

使用版はPython 3.14.9、uv 0.13.6、FastAPI 0.162.0、Boto3 / botocore 1.43.121、MiniStack 1.5.33。確認日は2026年12月6日、macOS ARM64です。依存・ロックと、既存の売上の保存方式は変更していません。

完成版は[day15タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day15)で共有する予定です。レビュー承認・PRマージ後に作成するため、現時点では未作成です。詳しい[集計仕様](https://github.com/hirolisberger/sales-manager-dashboard/blob/day15/docs/REPORTS.md)、[コマンド解説](https://github.com/hirolisberger/sales-manager-dashboard/blob/day15/docs/DAY15_COMMANDS.md)、[検証記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day15/docs/DAY15_REVIEW.md)もそのタグへ含める予定です。Qiita公開前に参照先を確認します。

## 1. 期間と集計単位を分ける

追加したAPIは2つです。

| API | 用途 |
| --- | --- |
| GET /reports/sales | group_by=day/monthで日別・月別 |
| GET /reports/products | 商品UUID別 |

どちらもstart_dateとend_dateを必須にし、終了日を含む1〜366日を指定します。product_idは任意です。売上集計ではgroup_byを必須にし、商品別へgroup_byは送りません。

期間が2025-12-31〜2026-01-03で月別を選んだ場合、12月全体・1月全体を読むわけではありません。その期間内の売上だけを2025-12と2026-01へまとめます。

初期設計のOpenAPI YAMLを正本として、実装した範囲・処理上限・最大行数の説明を更新しました。JSON版を別に増やしていません。

## 2. 最新版と取消の扱いをそろえる

[Day 4の保存設計](https://github.com/hirolisberger/sales-manager-dashboard/blob/day04/docs/DATA_MODEL.md)では、売上の最新版と日付別のコピー、履歴を同じトランザクションで保存する方針を決めました。今回の集計は日付別コピーを読みます。

```text
店舗内のDAY#計上日 / SALE#売上ID
  → confirmedだけを選ぶ
  → product_id指定時は一致する明細だけを選ぶ
  → 整数の金額・数量・売上件数を加算
```

履歴を全部足すと、元の売上と訂正後の売上を二重に数えてしまいます。履歴は読まず、日付別の最新版だけを対象にします。取消済みは、金額を保持していても集計から除外します。

商品名や標準単価を現在のマスタから読み直して金額を作ることもしません。保存済みのproduct_id、実売単価、数量、明細金額を使うため、マスタの改名・無効化だけで過去の集計額は変わりません。

計上日は日付として扱い、UTCの登録・訂正時刻から日別の売上を作りません。

## 3. 金額・数量と、売上件数を分ける

共通して返す値は次の3つです。

| 項目 | 意味 |
| --- | --- |
| amount_yen | 対象明細の税込金額合計 |
| quantity | 対象明細の数量合計 |
| sale_count | 対象の売上IDを重複除外した件数 |

コーヒーと紅茶が同じ売上に含まれる場合、その売上はコーヒー側・紅茶側では各1件ですが、全体では1件です。商品別のsale_countを足して全体件数にはしません。

また、同じ紅茶が同じ売上の2行に分かれていても、紅茶の件数は1件です。実装では売上1件の明細を商品ごとにまとめてから、商品行の件数を1回だけ増やします。

0円の有効な売上も、対象明細があれば数量と件数へ含めます。「0円だから取引がない」とは扱いません。

金額計算はPythonの整数だけを使います。APIの数値上限はJavaScriptの安全な整数範囲9,007,199,254,740,991とし、超過は422 REPORT_LIMIT_EXCEEDEDです。丸めた値や小数へ変換して返しません。

## 4. 空の日付・月を0で補う

日別・月別は期間内のbucketを先に作ります。データがない日や月も、金額・数量・件数0の行を返します。日別はYYYY-MM-DD、月別はYYYY-MMの昇順です。

```json
{
  "bucket": "2026-01-01",
  "amount_yen": 0,
  "sale_count": 0,
  "quantity": 0
}
```

商品別は期間内に対象明細がある商品のみを返します。空ならrows=[]です。0円の取引がある商品は、数量・件数を持つ行として残ります。

商品別の行には商品IDだけを返し、名称の表示は次回の画面で現在マスタと対応付ける予定です。明細画面の「取引時名称」とは役割を分けます。

## 5. 内部ページを最後まで読む

DynamoDB Queryは、一度で全件を返すとは限りません。Limitや1MiBの境界があり、LastEvaluatedKeyがあれば続けて読む必要があります。一般に、空のItemsと継続キーが返る場合もあります。[AWS Query公式資料](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_Query.html)

既存のDynamoRepository.query_pageを使い、店舗・日付のパーティションを1ページ最大100件、ConsistentRead=Trueで読みます。ScanやGSIには切り替えません。

空の内部ページはテストダブルで再現し、実MiniStackでは同じ日に101件を登録して、2ページ以上の合計が欠けないことを確認しました。実AWSの1MiB境界を試験した結果ではありません。

今回はオンデマンドの同期集計を採用し、事前集計はまだ導入しません。訂正・取消と日付移動のルールを先にそろえ、小規模なデータで検証します。実AWSでの応答時間・費用と、事前集計の必要性は後続Dayの評価対象です。

## 6. 上限を超えたら途中合計を返さない

1要求の上限を次のようにしました。

| 対象 | 上限 |
| --- | --- |
| 内部Query | 1,000回 |
| 読んだ売上 | 50,000件。取消・商品不一致も含む |
| 商品別の対象商品 | 1,000種類 |

Query数の超過は503 QUERY_BUDGET_EXCEEDED、件数・商品数の超過は503 REPORT_BUDGET_EXCEEDEDを返します。Retry-After: 1も付けますが、範囲が大きい場合は期間や条件を見直す必要があります。途中までの合計を200として返すことはしません。

これらの上限は応答時間・読取容量・費用の保証ではありません。SDK通信や同時実行を含む負荷試験は別に必要です。

## 7. 強い整合性と、集計全体の同一時点性を区別する

ConsistentRead=Trueは、各読み取りで更新済みの値を読む指定です。複数日の読み取りを、集計開始時点の一つのスナップショットへ固定するものではありません。[AWSの読み取り整合性資料](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html)

読み取り中に計上日が移動し、同じ売上IDが別の日に再出現した場合は、503 REPORT_CHANGEDとして再取得を促します。これは二重加算を防ぐ検出で、同時更新のすべてを検知する保証ではありません。読み終えた日付へ移動した売上が欠ける可能性などは残ります。

日別・月別・商品別の呼び出し間も同一時点には固定しません。今回の金額一致は、同時更新がない同じデータ状態で確認しています。

## 8. 架空データで期待値を確認する

確認期間は2025-12-31〜2026-01-03です。期間外の12月30日と1月4日にも売上を用意します。

| 計上日 | 最新の内容 | 集計へ含む金額 |
| --- | --- | --- |
| 12月31日 | コーヒー550円×1、紅茶330円×1へ訂正済み | 880円 |
| 1月1日 | 紅茶330円×2を取消済み | 0円 |
| 1月2日 | コーヒー550円×1 | 550円 |
| 1月3日 | コーヒー0円×1 | 0円・有効な1件 |

全体は1,430円・数量4・売上3件です。

| 集計 | 期待値 |
| --- | --- |
| 月別 | 2025-12は880円・1件、2026-01は550円・2件 |
| コーヒー | 1,100円・数量3・3件 |
| 紅茶 | 330円・数量1・1件 |
| 商品別件数の合計 | 4件。全体は3件 |

元のコーヒー2個を1個へ訂正した差額と、取消した紅茶660円が正しく反映されることを、実APIから確認します。

## 9. ローカルで試す

すべてsales-manager-dashboard/から実行し、Day 14までの固定環境を導入済みとします。新規導入や個々の引数の意味は、前述のコマンド解説を参照してください。

ターミナルCでMiniStackとレビュー用データを準備します。

```sh
export PATH="$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
docker compose --env-file /dev/null -f compose.yaml up -d --wait
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day15_reports.py --prepare-review
```

--prepare-reviewはsales-manager-test-day15-reviewだけに架空データを準備し、一時APIを終了します。テーブルは残します。既存テーブルがある場合は上書き・再投入しません。普段のデータやday14-reviewを変更する操作ではありません。

ターミナルAで、手動確認用APIを別途起動して動かしたままにします。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day15-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

ターミナルBから、次の3本を順に実行します。

```sh
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-12-31&end_date=2026-01-03&group_by=day'
curl -i 'http://127.0.0.1:8000/reports/sales?start_date=2025-12-31&end_date=2026-01-03&group_by=month'
curl -i 'http://127.0.0.1:8000/reports/products?start_date=2025-12-31&end_date=2026-01-03'
```

HTTP 200と全体1,430円・数量4・3件、日付/月/商品ごとのrowsを確認します。今回はJSONを確認する回なので、Next.jsを起動する必要はありません。

## 10. 検証結果

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --group contracts --locked python scripts/verify_day04_contract.py
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day15_reports.py
```

| 検証 | 結果 |
| --- | --- |
| Python単体・回帰 | 412件成功。既存337＋集計75 |
| API仕様と独立した期待値 | 6グループ成功 |
| Ruff | 成功 |
| 実Uvicorn・HTTP・MiniStack | 10項目成功 |
| sdist/wheel生成 | 成功。新規集計モジュールの収録も確認 |

単体では366/367日、年末・月末・うるう日・年1/9999、空バケット、同一商品の複数行、0円、予算超過、数値上限、店舗境界、保存データの不整合を確認しました。二重出現や予算超過はテスト内で条件を作って検証しており、実AWSの障害・負荷試験を完了したとは扱いません。

実MiniStackでは、訂正・取消・日付移動、マスタ改名・無効化、101件のページング、366日の空結果、レスポンスとエラーのAPI仕様を確認しています。

自動試験は専用のAPIとランダムな一時テーブルを使うため、手動確認用のAは不要です。MiniStackは起動が必要です。終了時には作成した一時資源だけを削除し、レビュー用テーブルと既存MiniStackは保持しました。

## 今回作ったものと次回

日別・月別・商品別に、金額・数量・売上件数をそろえて返すAPIを作りました。最新版・取消・0円と、商品別の件数の意味を明確にし、処理途中の合計を正常結果として返さないようにしています。

次のDay 16では、このAPIを使ったダッシュボードと期間・集計単位の切り替えを作る予定です。Day 15の実装・記事のレビュー承認とPRマージ後、開始指示を受けて着手します。Qiitaへの投稿は別途の指示を待ちます。

実AWS・認証/権限・配備・負荷と費用・複数ページの同一時点性は未検証・未対応の範囲です。公式資料の確認日：2026年12月6日。
