# 売上管理システム　全25回の目次

初めて試す方は[最終版の起動手順](DAY25_COMMANDS.md)から始められます。記事の見出しを開くとこのリポジトリの原稿、右端を開くとその回のコードと資料を確認できます。

日付は2026年の公開予定日（日本時間）です。原稿の完成やGitHubへの反映と、Qiitaでの公開は別に管理しています。2026年12月21日の照合時点で、本編25件とも個別のQiita公開URLは未確認です。公開・限定共有・予約の有無は原稿から推測せず、投稿者の記録と照合します。

Day 1はマージコミット、Day 2〜24は注釈付きタグを参照します。Day 25のタグはレビュー承認・マージ後に作成予定です。それまでは最終回の原稿と[確認記録](DAY25_REVIEW.md)をこのブランチで読めます。準備編は本編の25回に含めません。

## Day 01-04

要件と設計。Day 1〜2には当初のLocalStack案が残っています。比較とMiniStack採用の経緯はDay 3を参照してください。

| Day | 公開予定日 | 記事原稿 | コードと資料 |
| --- | --- | --- | --- |
| 01 | 2026-12-01 | [25日で売上管理システムを作る：要件定義と全体設計](../qiita/day01-requirements-and-architecture.md) | [3b4292f](https://github.com/hirolisberger/sales-manager-dashboard/tree/3b4292f901f7e3553c5a19a9e286304348b4810b) |
| 02 | 2026-12-02 | [Next.jsとPythonを同じリポジトリで育てる開発環境づくり](../qiita/day02-nextjs-python-development-environment.md) | [day02](https://github.com/hirolisberger/sales-manager-dashboard/tree/day02) |
| 03 | 2026-12-03 | [MiniStackとLocalStackを比べてローカルAWS環境を作る](../qiita/day03-ministack-localstack-local-aws.md) | [day03](https://github.com/hirolisberger/sales-manager-dashboard/tree/day03) |
| 04 | 2026-12-04 | [売上データとAPIを設計する：DynamoDBのキーと更新ルール](../qiita/day04-data-model-and-api-contract.md) | [day04](https://github.com/hirolisberger/sales-manager-dashboard/tree/day04) |

## Day 05-10

APIで金額を確定し、訂正・取消と再送を扱います。

| Day | 公開予定日 | 記事原稿 | コードと資料 |
| --- | --- | --- | --- |
| 05 | 2026-12-05 | [Python APIの土台を作る：FastAPI・設定・共通エラー・テスト](../qiita/day05-fastapi-foundation-and-tests.md) | [day05](https://github.com/hirolisberger/sales-manager-dashboard/tree/day05) |
| 06 | 2026-12-06 | [MiniStackで永続化する：データアクセス層と初期データ](../qiita/day06-ministack-persistence-and-seed-data.md) | [day06](https://github.com/hirolisberger/sales-manager-dashboard/tree/day06) |
| 07 | 2026-12-07 | [商品マスタAPIを作る：登録・更新・無効化と入力検証](../qiita/day07-product-master-api.md) | [day07](https://github.com/hirolisberger/sales-manager-dashboard/tree/day07) |
| 08 | 2026-12-08 | [売上登録APIを作る：明細と金額計算を正しく扱う](../qiita/day08-sales-registration-and-amount-calculation.md) | [day08](https://github.com/hirolisberger/sales-manager-dashboard/tree/day08) |
| 09 | 2026-12-09 | [売上検索APIを作る：期間指定・詳細取得・ページング](../qiita/day09-sales-search-detail-and-pagination.md) | [day09](https://github.com/hirolisberger/sales-manager-dashboard/tree/day09) |
| 10 | 2026-12-10 | [売上の訂正・取消を実装する：重複登録と同時更新への対策](../qiita/day10-sales-correction-and-cancellation.md) | [day10](https://github.com/hirolisberger/sales-manager-dashboard/tree/day10) |

## Day 11-16

Next.jsの画面で複数明細を入力し、日別・月別・商品別で確認します。

| Day | 公開予定日 | 記事原稿 | コードと資料 |
| --- | --- | --- | --- |
| 11 | 2026-12-11 | [Next.jsとPython APIをつなぐ：共通レイアウトと通信処理](../qiita/day11-nextjs-layout-and-api-client.md) | [day11](https://github.com/hirolisberger/sales-manager-dashboard/tree/day11) |
| 12 | 2026-12-12 | [商品管理画面を作る：フォームと入力エラーの扱い](../qiita/day12-product-management-ui.md) | [day12](https://github.com/hirolisberger/sales-manager-dashboard/tree/day12) |
| 13 | 2026-12-13 | [売上登録フォームを作る：明細入力から金額確認まで](../qiita/day13-sales-registration-form.md) | [day13](https://github.com/hirolisberger/sales-manager-dashboard/tree/day13) |
| 14 | 2026-12-14 | [売上一覧・詳細・訂正・取消の画面を作る：検索から変更履歴まで](../qiita/day14-sales-management-ui.md) | [day14](https://github.com/hirolisberger/sales-manager-dashboard/tree/day14) |
| 15 | 2026-12-15 | [日別・月別・商品別の集計APIを作る：訂正・取消と件数の数え方](../qiita/day15-sales-aggregation-api.md) | [day15](https://github.com/hirolisberger/sales-manager-dashboard/tree/day15) |
| 16 | 2026-12-16 | [売上ダッシュボードを作る：期間・日別/月別・商品別の集計を画面へ](../qiita/day16-sales-dashboard.md) | [day16](https://github.com/hirolisberger/sales-manager-dashboard/tree/day16) |

## Day 17-21

CSVを出し入れし、ログインからブラウザー試験とCIまでつなげます。

| Day | 公開予定日 | 記事原稿 | コードと資料 |
| --- | --- | --- | --- |
| 17 | 2026-12-17 | [売上CSVを出力してS3へ保存する：文字コード・再送・ダウンロードの検証](../qiita/day17-csv-export-and-s3.md) | [day17](https://github.com/hirolisberger/sales-manager-dashboard/tree/day17) |
| 18 | 2026-12-18 | [CSVで売上を取り込む：行単位の検証と重複対策](../qiita/day18-csv-import-validation-and-duplicates.md) | [day18](https://github.com/hirolisberger/sales-manager-dashboard/tree/day18) |
| 19 | 2026-12-19 | [ログインとアクセス制御を実装する：Cognito・JWT・サーバー側セッション](../qiita/day19-cognito-authentication-and-access-control.md) | [day19](https://github.com/hirolisberger/sales-manager-dashboard/tree/day19) |
| 20 | 2026-12-20 | [商品登録からCSVまで自動確認する：結合テストとPlaywrightのE2Eテスト](../qiita/day20-integration-and-e2e-tests.md) | [day20](https://github.com/hirolisberger/sales-manager-dashboard/tree/day20) |
| 21 | 2026-12-21 | [GitHub Actionsでコードと記事の品質を確認する：テスト・ビルド・Markdown](../qiita/day21-github-actions-quality-checks.md) | [day21](https://github.com/hirolisberger/sales-manager-dashboard/tree/day21) |

## Day 22-25

アプリを東京に配備して見つけた問題と、監視・復旧の検証を振り返ります。

| Day | 公開予定日 | 記事原稿 | コードと資料 |
| --- | --- | --- | --- |
| 22 | 2026-12-22 | [AWS構成をコードで管理する：IaC・権限・環境分離](../qiita/day22-aws-cloudformation-and-permissions.md) | [day22](https://github.com/hirolisberger/sales-manager-dashboard/tree/day22) |
| 23 | 2026-12-23 | [MiniStackからAWSへ：Next.jsとFastAPIをLambdaに非公開で配備する](../qiita/day23-ministack-to-aws-lambda.md) | [day23](https://github.com/hirolisberger/sales-manager-dashboard/tree/day23) |
| 24 | 2026-12-24 | [売上管理システムの障害に備える　Lambdaの503を検知し、DynamoDBから売上を復元する](../qiita/day24-operations-monitoring-and-recovery.md) | [day24](https://github.com/hirolisberger/sales-manager-dashboard/tree/day24) |
| 25 | 2026-12-25 | [25日で作った売上管理システムを振り返る　最初に決めた1,430円は再現できたか](../qiita/day25-sales-dashboard-retrospective.md) | [day25](https://github.com/hirolisberger/sales-manager-dashboard/tree/day25) |
