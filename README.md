# sales-manager-dashboard / 売上管理システム

小規模店舗の商品別売上を管理する `sales-manager-dashboard` を、Next.js、Python、ローカルAWS環境、AWSで開発します。Day 3ではMiniStackを採用する構成とし、LocalStackとの比較結果も記録します。開発過程はQiita Advent Calendar 2026向けの本編25記事と、追加のDay 0準備編として記録します。

Day 0〜23はレビュー承認・mainへのマージ済みです。Day 23は[PR #22](https://github.com/hirolisberger/sales-manager-dashboard/pull/22)でマージし、[day23タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day23)は `eb665ba` を参照します。各featureブランチは保持します。

**Day 24はレビュー待ちです。** APIのHTTP 5xxを記録し、[監視用CloudFormation](infra/aws/monitoring.yaml)に5個のアラームを定義しました。異常と復帰の判定を手元で模擬し、MiniStackでSNSからSQSへの通知と、訂正済みの売上を別の表に復元する試験を行いました。手元で試すには[確認コマンド](docs/DAY24_COMMANDS.md)を使ってください。[運用手順](docs/DAY24_OPERATIONS.md)、[検証記録](docs/DAY24_REVIEW.md)、[記事の原稿](qiita/day24-operations-monitoring-and-recovery.md)に詳細があります。

Day 23は東京の検証環境で、修正版のAPIを使いログインからCSV取り込みまで7項目の成功を確認しました。現在は `private` でWebを非公開にし、Day 25完了まで検証ユーザーと公開用のIAM権限は維持します。[API更新手順](docs/DAY23_API_UPDATE.md)、[ローカル検証](docs/DAY23_COMMANDS.md)、[検証記録](docs/DAY23_REVIEW.md)、[記事](qiita/day23-ministack-to-aws-lambda.md)、[AWS構成と費用・撤去方法](docs/AWS_INFRASTRUCTURE.md)、[実AWSの手順](docs/DAY23_AWS.md)を参照してください。

## 目指す機能

- 小規模店舗の商品別売上管理
- 売上の登録・一覧・詳細・訂正・取消
- 商品などのマスタ管理
- 期間や商品による検索、日別・月別・商品別の集計、ダッシュボード
- 日別・月別の表示切り替えと、過去の指定日・月の売上の参照
- CSVによる出力と取り込み
- 認証・アクセス制御、入力検証、監視
- ローカルAWSエミュレーターでの検証とAWSへのデプロイ

## ユーザーから確認済みの業務前提

| 項目 | 方針 |
| --- | --- |
| 利用場面 | 小規模店舗の商品別売上管理 |
| 利用者・権限 | 管理者のみ。将来アカウントを分けても同じ画面を使用する想定。利用者ごとの画面や複数ロールは初期要件に含めない |
| 完成の基準 | 商品登録、売上登録、日別・月別の売上集計、CSV出力を一連の操作として行える |
| 期間の切り替え | 日別・月別の表示・集計単位を切り替え、過去の指定日・月の売上を参照できる |
| 金額 | 日本円の税込整数円・整数数量。小数の入力は拒否し、税抜額・消費税額の内訳は初期範囲に含めない |
| 計上日と変更 | 日本時間の取引日を手入力でき、過去日の登録・訂正・取消を認めて変更履歴を残す。訂正後の最新版を集計し、取消済みは除外する |
| Day 1のレビュー対象 | 商品・売上の項目、入力上限、未来日の扱い、期間・集計・CSV・履歴・構成の設計案 |

税込整数円・整数数量と、計上日・訂正取消・集計の方針はDay 1の追加質問で確認済みです。今回の金額範囲では丸め処理は発生しません。その他の詳細も [REQUIREMENTS.md](docs/REQUIREMENTS.md) の設計案としてレビュー承認を受けました。CSV取り込みはDay 18の追加機能とし、会計・税務申告や多通貨対応は初期範囲に含めません。

## 技術方針

| 領域 | 方針 |
| --- | --- |
| フロントエンド | Next.js / TypeScript |
| バックエンド | Python 3.14.9 / FastAPI 0.162.0 / Uvicorn 0.54.0。Day 5の基盤は承認・マージ済み。Day 6でBoto3 / botocore 1.43.121と保存層を追加 |
| ローカルAWS環境 | MiniStack 1.5.33。Docker Compose・digest固定・名前付きボリューム。LocalStack 2026.8.2の比較条件は手順書に記録 |
| AWS | DynamoDB、S3、Cognito、Secrets Manager、ECR、CloudWatch Logsを使う検証用構成 |
| フロントエンド配信 | HTTP APIからWeb用Lambdaへ接続。WebからPythonのAPI用Lambdaを同期呼び出しする設計 |
| インフラ | 東京リージョン向けCloudFormation。検証環境ごとにスタックを分離 |
| 品質管理 | フロントエンド・API・集計のテスト、ローカルAWS連携確認、CI |

候補技術の採否、依存バージョン、エミュレーターで利用する機能の対応範囲は、各Dayで公式資料と動作を確認して決定します。Day 24の変更は実AWSに適用していません。

Day 3の追加比較では、Auth Token設定後のLocalStackの起動とDynamoDB・S3の検証も成功しました。Cognitoは今回の無料ライセンス対象外という応答だったため、無料でCognitoまで検証する目的に対してMiniStackを推奨します。詳細は [比較結果](docs/LOCAL_AWS.md) を参照してください。

## 現在のファイル構成

```text
AdventCalendar_2026/
└── sales-manager-dashboard/ # プロジェクト・Gitのルート
    ├── .git/                # 既存の履歴を引き継いだGit管理情報
    ├── .gitignore           # 生成物・秘密情報の除外
    ├── .nvmrc               # Node.jsの採用版
    ├── compose.yaml         # MiniStackの起動・状態保持
    ├── AGENTS.md            # 開発・記事・レビュー・Git・公開のルール
    ├── README.md            # 概要と進め方
    ├── apps/
    │   ├── web/             # Next.js・npmロック・設定見本・起動確認ページ
    │   └── api/             # Pythonパッケージ・uvロック・設定見本
    ├── .github/workflows/ci.yaml # GitHub Actionsの品質確認
    ├── infra/aws/           # CloudFormation定義と検査ツールのロック
    ├── infra/local-aws/     # 検証専用SDK・ロックとLocalStack比較用Compose
    ├── scripts/             # ローカルAWS・E2E・文書・IaCの検査
    ├── docs/
    │   ├── ARTICLE_PLAN.md  # 本編25記事とDay 0の計画
    │   ├── DAY0_SETUP.md    # 開発準備の記録
    │   ├── REQUIREMENTS.md  # Day 1の業務要件と完成条件
    │   ├── ARCHITECTURE.md  # Day 1の構成図と設計判断
    │   ├── DAY1_REVIEW.md   # Day 1の設計例と検証記録
    │   ├── DEVELOPMENT.md   # Day 2の環境導入・起動・検証手順
    │   ├── DAY2_REVIEW.md   # Day 2の実行結果とレビュー項目
    │   ├── LOCAL_AWS.md     # Day 3の比較・起動・停止・環境分離
    │   ├── DAY3_REVIEW.md   # Day 3の検証結果とレビュー項目
    │   ├── DATA_MODEL.md    # Day 4の保存設計
    │   ├── API_CONTRACT.md  # API仕様書の説明。正本はcontracts/openapi.yaml
    │   ├── API_FOUNDATION.md # Day 5のHTTP基盤
    │   ├── DAY5_REVIEW.md   # Day 5の検証・承認・マージ記録
    │   ├── PERSISTENCE.md   # Day 6の保存層・初期データの仕様
    │   ├── DAY6_COMMANDS.md # Day 6の全コマンドと各指定の意味
    │   ├── DAY6_REVIEW.md   # Day 6の検証とレビュー項目
    │   ├── PRODUCT_API.md   # Day 7の商品API仕様
    │   ├── DAY7_COMMANDS.md # Day 7の全コマンドと各指定の意味
    │   ├── DAY7_REVIEW.md   # Day 7の検証とレビュー項目
    │   ├── SALE_REGISTRATION.md # Day 8の売上登録仕様
    │   ├── DAY8_COMMANDS.md # Day 8の全コマンドと各指定の意味
    │   ├── DAY8_REVIEW.md   # Day 8の検証とレビュー項目
    │   ├── SALE_QUERIES.md  # Day 9の検索・詳細・ページング仕様
    │   ├── DAY9_COMMANDS.md # Day 9の全コマンドと各指定の意味
    │   ├── DAY9_REVIEW.md   # Day 9の検証とレビュー項目
    │   ├── SALE_CHANGES.md # Day 10の訂正・取消・履歴仕様
    │   ├── DAY10_COMMANDS.md # Day 10の全コマンド解説
    │   ├── DAY10_REVIEW.md # Day 10の検証とレビュー項目
    │   ├── CSV_EXPORTS.md # Day 17のCSV/S3仕様
    │   ├── DAY17_COMMANDS.md # Day 17の手動・自動確認
    │   ├── DAY17_REVIEW.md # Day 17の検証とレビュー
    │   ├── CSV_IMPORTS.md # Day 18の取り込み仕様
    │   ├── DAY18_COMMANDS.md # Day 18の手動・自動確認
    │   ├── DAY18_REVIEW.md # Day 18の検証とレビュー
    │   ├── AUTHENTICATION.md # Day 19の認証・セッション仕様
    │   ├── DAY19_COMMANDS.md # Day 19の手動・自動確認
    │   ├── DAY19_REVIEW.md # Day 19の検証とレビュー
    │   ├── DAY20_COMMANDS.md # 結合・E2Eの確認手順
    │   ├── DAY20_REVIEW.md # Day 20の検証とレビュー
    │   ├── CI.md # GitHub Actionsの構成
    │   ├── DAY21_COMMANDS.md # CIと同じ確認を手元で行う手順
    │   ├── DAY21_REVIEW.md # Day 21の検証とレビュー
    │   ├── AWS_PREPARATION.md # AWS認証と予算の準備
    │   ├── AWS_INFRASTRUCTURE.md # 構成・費用・撤去手順
    │   ├── DAY22_COMMANDS.md # AWS認証不要のテンプレート検査
    │   ├── DAY22_REVIEW.md # Day 22の検証とレビュー
    │   ├── DAY23_AWS.md # 許可後の実環境検証
    │   ├── DAY23_API_UPDATE.md # 非公開のままAPIだけを更新する手順
    │   ├── DAY23_COMMANDS.md # ローカルでのLambda向け試験
    │   ├── DAY23_REVIEW.md # Day 23の確認記録
    │   ├── DAY24_COMMANDS.md # 通知・復元のローカル確認
    │   ├── DAY24_OPERATIONS.md # 検知・調査・復旧・保存期間
    │   ├── DAY24_REVIEW.md # Day 24の確認記録
    │   ├── DASHBOARD.md # Day 16の集計画面仕様
    │   ├── DAY16_COMMANDS.md # Day 16の手動・自動確認
    │   ├── DAY16_REVIEW.md # Day 16の検証とレビュー
    │   ├── REPORTS.md # Day 15の集計API仕様
    │   ├── DAY15_COMMANDS.md # Day 15の起動・各コマンド解説
    │   ├── DAY15_REVIEW.md # Day 15の検証とレビュー項目
    │   ├── SALE_MANAGEMENT_UI.md # Day 14の売上検索・変更画面仕様
    │   ├── DAY14_COMMANDS.md # Day 14の起動・各コマンド解説
    │   ├── DAY14_REVIEW.md # Day 14の検証とレビュー項目
    │   ├── SALE_UI.md # Day 13の売上登録画面仕様
    │   ├── DAY13_COMMANDS.md # Day 13の起動・各コマンド解説
    │   ├── DAY13_REVIEW.md # Day 13の検証とレビュー項目
    │   ├── PRODUCT_UI.md # Day 12の商品画面仕様
    │   ├── DAY12_COMMANDS.md # Day 12の起動・全コマンド解説
    │   ├── DAY12_REVIEW.md # Day 12の検証とレビュー項目
    │   ├── WEB_FOUNDATION.md # Day 11の画面・通信仕様
    │   ├── DAY11_COMMANDS.md # Day 11の起動・全コマンド解説
    │   ├── DAY11_REVIEW.md # Day 11の検証とレビュー項目
    │   └── ROADMAP.md       # Day 1〜25の開発・記事計画
    └── qiita/
        ├── day00-project-setup-and-github.md # Qiita向けDay 0記事
        ├── day01-requirements-and-architecture.md # Qiita向けDay 1記事
        ├── day02-nextjs-python-development-environment.md # Qiita向けDay 2記事
        ├── day03-ministack-localstack-local-aws.md # Qiita向けDay 3記事
        ├── day04-data-model-and-api-contract.md # Qiita向けDay 4記事
        ├── day05-fastapi-foundation-and-tests.md # Qiita向けDay 5記事
        ├── day06-ministack-persistence-and-seed-data.md # Qiita向けDay 6記事
        ├── day07-product-master-api.md # Qiita向けDay 7記事
        ├── day08-sales-registration-and-amount-calculation.md # Qiita向けDay 8記事
        ├── day09-sales-search-detail-and-pagination.md # Qiita向けDay 9記事
        ├── day10-sales-correction-and-cancellation.md # Qiita向けDay 10記事
        ├── day11-nextjs-layout-and-api-client.md # Qiita向けDay 11記事
        ├── day12-product-management-ui.md # Qiita向けDay 12記事
        ├── day13-sales-registration-form.md # Qiita向けDay 13記事
        ├── day14-sales-management-ui.md # Qiita向けDay 14記事
        ├── day15-sales-aggregation-api.md # Qiita向けDay 15記事
        ├── day16-sales-dashboard.md # Qiita向けDay 16記事
        ├── day17-csv-export-and-s3.md # Qiita向けDay 17記事
        ├── day18-csv-import-validation-and-duplicates.md # Qiita向けDay 18記事
        ├── day19-cognito-authentication-and-access-control.md # Qiita向けDay 19記事
        ├── day20-integration-and-e2e-tests.md # Qiita向けDay 20記事
        ├── day21-github-actions-quality-checks.md # Qiita向けDay 21記事
        ├── day22-aws-cloudformation-and-permissions.md # Qiita向けDay 22記事
        ├── day23-ministack-to-aws-lambda.md # Day 23の原稿
        └── day24-operations-monitoring-and-recovery.md # Day 24の原稿
```

`AdventCalendar_2026/` の直下にある `sales-manager-dashboard/` が、プロジェクトとGitのルートです。これまでの成果物と `.git` をすべてこの中に移動しました。今後作成するソースコード、記事、設定、ドキュメントもこの中に配置します。

親の `AdventCalendar_2026/` から作業を始める場合は、次のコマンドで移動します。

```sh
cd sales-manager-dashboard
```

以降のパスは、特記がない限りプロジェクトルートからの相対パスです。開発コマンドとGit操作もプロジェクトルートで実行します。

記事本文は `qiita/` に配置しています。Day 2で `apps/web/`（Next.js）と `apps/api/`（Python）、Day 3で `compose.yaml` と `infra/local-aws/`・`scripts/` を追加しました。ローカルAWSの起動・確認・停止は [LOCAL_AWS.md](docs/LOCAL_AWS.md) に従ってください。AWS検証環境の定義は `infra/aws/` にあります。

`docs/GITHUB_SETUP.md` と `docs/PROGRESS.md` はローカル専用資料として保持し、Gitの追跡対象から外します。上の構成図は共有するファイルを示しており、この2ファイルはclone先には含まれません。レビュー・検証の共有情報はREADME、各Dayの確認記録、PRで確認できます。

`qiita/` は投稿前のレビュー、投稿後の修正履歴、各Dayのコードとの対応を確認するため、引き続きGitで管理します。Qiitaへの投稿後もMarkdown原稿を残します。

## Day 0：開発前の準備

準備の記録は [DAY0_SETUP.md](docs/DAY0_SETUP.md)、公開用の本文は [Day 0記事](qiita/day00-project-setup-and-github.md) にまとめています。ユーザーの方針変更により、Day 0もQiita公開を想定して作成します。本編25記事とは別の準備編とし、公開日は未定です。Day 1〜25の公開予定日は維持します。

Day 0の資料と記事は `feature/day00` で作成し、2026-10-28にレビュー承認を受けてローカルmainへマージしました。記事のコマンド例では個人名・メールアドレス・PC名・ローカルパスを仮表記にします。個人アカウント側の公開用リポジトリは作成済みで、記事に確定したURLを記載しています。Day 1はユーザーの開始指示を受けてから着手します。Qiitaへの投稿は別途の明示的な指示が必要です。

## 開発とレビュー

Day 1の成果物は [要件定義](docs/REQUIREMENTS.md)、[全体設計](docs/ARCHITECTURE.md)、[設計確認記録](docs/DAY1_REVIEW.md)、[Qiita記事](qiita/day01-requirements-and-architecture.md) です。`feature/day01` で作成し、2026-10-28のレビュー承認後にmainへマージしました。Day 2は2026-10-29の開始指示を受け、`feature/day02` で [環境構築手順](docs/DEVELOPMENT.md)、[確認記録](docs/DAY2_REVIEW.md)、[記事](qiita/day02-nextjs-python-development-environment.md) とコード・設定を作成しました。

開発は毎日行う必要はなく、ユーザーの都合に合わせて進めます。1回の作業では原則一つのDayを扱い、公開日程とは分けて管理します。

1. ユーザーの開始指示を受けて、次のDayに着手します。
2. 前Dayの承認・マージを反映したmainから `feature/dayNN` を作成します。
3. そのDayのソースコードや設定と、対応する `qiita/dayNN-<topic>.md` を一緒に作成・検証します。
4. 両方が完成し、必要な動作確認を終えたら、featureブランチをGitHubへpushしてmain向けのPRを作成します。開発を「実装完了」、レビューを「レビュー待ち」にし、テスト結果・記事・PRのURLを提示して停止します。
5. 修正指示は同じfeatureブランチでコードと記事の両方へ反映し、検証して同じPRへpushします。
6. ユーザーが対象Dayの「レビューOK」を伝えた場合のみ承認済みにし、GitHub上でPRをmainへマージします。ローカルmainを同期し、マージコミットに `dayNN` の注釈付きタグを付け、タグもpushします。次のDayは開始指示を受けてから着手します。

このPR・タグ運用は、2026-10-29のユーザー指示によりDay 2以降に適用します。featureのpush・PR作成と、レビュー承認後のPRマージ・タグのpushは、この方針に沿って行います。Day 0・Day 1はローカルでマージした実績を保持し、過去Dayのタグ付与は別途の指示を受けて行います。

featureブランチはpush後にGitHubから確認でき、マージ後も原則保持します。Qiita記事では、各Dayの完成版を `day01`、`day02` などのタグで案内します。例えば `day02` 作成・push後の参照先は `https://github.com/hirolisberger/sales-manager-dashboard/tree/day02` です。タグはそのDayまでのコード・設定・記事を含む状態を参照します。共有済みタグは移動・上書きせず、修正時には別タグを付けます。

次のDayへの着手には、実装完了、必要な動作確認の実施、記事Markdownの完成、ユーザーのレビュー承認が必要です。Qiitaへの投稿・予約登録・公開完了は着手条件に含めません。レビュー待ちの間は次のDayへ自動的に進みません。

各Dayの完了報告には、実装内容、変更ファイル、テスト・動作確認結果、記事保存先、レビュー確認項目、未解決事項、次のDayへ進める状態かどうかを記載します。

Gitリポジトリのルートはsales-manager-dashboard/です。作者名・GitHub上の紐づけ先はhirolisbergerとし、確認済みnoreplyを使います。作業ブランチはPR #17マージ済みmain 47f760aから作成したfeature/day19です。Day 19はレビュー待ちで、PRは既定どおりブラウザーで作成・マージします。

GitHubの接続先は [hirolisberger/sales-manager-dashboard](https://github.com/hirolisberger/sales-manager-dashboard) です。承認済みのDay 0資料・記事を含むmainの初回pushを完了し、ローカルとGitHub側のコミットID一致を確認しています。個人環境の認証・復旧記録はローカル資料で管理し、公開リポジトリには含めません。

詳しいルールは [AGENTS.md](AGENTS.md)、各Dayの到達点は [ROADMAP.md](docs/ROADMAP.md)、全25記事のタイトル・概要案は [ARTICLE_PLAN.md](docs/ARTICLE_PLAN.md) を参照してください。

## Qiitaへの公開

**本編の公開予定日は2026年12月1日〜12月25日、毎日1記事に固定**します。Day 1は12月1日、Day 25は12月25日です。追加のDay 0は公開日未定として別管理します。日付は日本時間（Asia/Tokyo）で管理し、公開時刻は未設定です。開発・レビューが早く完了しても、予定日前に全体公開しません。

記事はローカルの下書きから作成し、Qiitaを利用する場合も非公開の下書き、または限定共有を基本とします。レビュー承認だけを理由に投稿せず、Qiitaへの投稿・更新・限定共有・予約登録・全体公開は、ユーザーが明示的に許可した範囲でのみ行います。

公開前に記事の内容、URL、公開範囲を確認します。予約登録にはQiita公式のAdvent Calendar予約投稿機能を優先し、利用可否と操作仕様は実行時に確認します。登録成功時は対象日と結果を記録し、失敗・確認不能時は「未登録」と報告します。予約登録だけでは公開済みにしません。

ローカル専用の `docs/PROGRESS.md` では、次の状態を独立して記録します。記事ファイル、Qiita記事URL、検証結果、予約結果、実際の公開日時も管理します。共有が必要な結果は各Dayの確認記録・PRにも残します。

| 項目 | ステータス |
| --- | --- |
| 開発 | 未着手 / 実装中 / 実装完了 |
| レビュー | 未着手 / レビュー待ち / 修正中 / 承認済み |
| 公開 | 未投稿 / 限定共有 / 予約登録済み / 公開済み |

Qiita記事URLは限定共有・予約登録時にも取得後に記録します。公開が遅れても予定日は書き換えず、実際の公開日時と遅延理由を別に残します。

## ローカル開発を始める前に

採用版はNode.js 24.22.2 / npm 11.19.1、Python 3.14.9 / uv 0.13.6です。導入・設定・停止方法は [DEVELOPMENT.md](docs/DEVELOPMENT.md) を参照してください。実行環境を切り替えた上で、プロジェクトルートから実行します。

```sh
npm --prefix apps/web ci
uv sync --project apps/api --locked
npm --prefix apps/web run dev
```

`http://127.0.0.1:3000` で確認用ページを表示します。別のターミナルでPython環境を確認します。

```sh
uv run --project apps/api --locked sales-manager-api
```

Python側はDay 5からHTTPサーバーを起動します。別ターミナルの`curl -i http://127.0.0.1:8000/health`で確認し、停止はCtrl+Cです。詳しくは [DAY5_COMMANDS.md](docs/DAY5_COMMANDS.md) を参照してください。Day 6のMiniStackへの保存・初期データは [DAY6_COMMANDS.md](docs/DAY6_COMMANDS.md) で別に確認します。

実認証情報は `.env` などのローカル設定や適切な秘密情報管理先に置き、Gitには含めません。共有する設定見本にはダミー値を使います。AWS実環境へのデプロイや課金リソースの作成は、対象と変更内容を確認してから行います。

商品管理画面を開くには[Day 12の手順](docs/DAY12_COMMANDS.md)に従い、Python APIとNext.jsを別ターミナルで起動します。API_BASE_URLはNext.jsサーバーだけに渡します。
