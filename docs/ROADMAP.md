# 全25日の開発・記事計画

## 進め方と前提

- この表は計画であり、実施・承認・公開の実績ではない。個人用台帳はローカル専用の `docs/PROGRESS.md` で管理し、共有する状態はREADME・各Dayの確認記録・PRに残す。
- 各記事のタイトル・概要案は [ARTICLE_PLAN.md](ARTICLE_PLAN.md) にまとめる。この表では開発テーマ・成果物・確認項目を管理する。
- 業務要件は [REQUIREMENTS.md](REQUIREMENTS.md)、概要は [README.md](../README.md) を参照する。小規模店舗・管理者のみ・税込整数円・整数数量を基本とし、日別・月別の集計切り替えと過去の売上参照を対象とする。
- Day 20は2026-12-16にレビュー承認を受け、[PR #19](https://github.com/hirolisberger/sales-manager-dashboard/pull/19)でmainへマージ済み（e9777d0）。[day20タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day20)を同マージへ作成・pushし、feature/day20を保持した。
- Day 21は2026-12-16にレビュー承認を受け、[PR #20](https://github.com/hirolisberger/sales-manager-dashboard/pull/20)でmainへマージ済み（f77e4e2）。[day21タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day21)を同マージへ作成・pushし、feature/day21を保持した。
- Day 22は2026-12-18に承認され、[PR #21](https://github.com/hirolisberger/sales-manager-dashboard/pull/21)でmainへマージ済み（06a6e29）。[day22タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day22)を同マージへ作成・pushし、feature/day22を保持した。
- Day 23は2026-12-21に承認され、[PR #22](https://github.com/hirolisberger/sales-manager-dashboard/pull/22)でmainへマージ済み（eb665ba）。[day23タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day23)を同コミットへpushし、feature/day23を保持した。ローカル手順はdocs/DAY23_COMMANDS.md、実AWSの手順はdocs/DAY23_AWS.md、結果はdocs/DAY23_REVIEW.md。実環境でログインとログアウトを確認し非公開に戻した。修正版APIの非公開配備と一時権限の解除は完了。再公開後に商品登録・CSV出力・CSV取り込みを含む7項目が成功。検証後の停止更新が完了し、`private` と `WebOrigin` なしを確認した。Day 25の作業完了までWebは非公開、Cognito検証ユーザーは有効、専用ロールの `SalesManagerWeb` は登録を維持する。`SalesManagerApiUpdate` は解除済み。再公開や撤去は別途確認する。コードレビューと実AWSの許可、Qiita公開を個別に扱う。
- Day 24は2026-12-21に承認され、[PR #23](https://github.com/hirolisberger/sales-manager-dashboard/pull/23)でmainへマージ済み。day24タグは `eb7d74d`、feature/day24は `c030b87` を保持。APIの5xxを記録し、別スタックの監視設定を `infra/aws/monitoring.yaml` に用意した。`docs/DAY24_COMMANDS.md` のローカル検証、`docs/DAY24_OPERATIONS.md` の運用手順と `docs/DAY24_REVIEW.md` の結果を参照する。監視用の変更は実AWSへ未適用。
- Day 25は `feature/day25` でレビュー待ち。最終確認は `docs/DAY25_COMMANDS.md`、結果は `docs/DAY25_REVIEW.md`、全25回の目次は `docs/SERIES.md` を参照する。承認・マージ後にday25タグを作成する。実AWSは非公開で維持し、撤去や権限変更は `docs/DAY25_OPERATIONS.md` に沿って別途判断する。Qiita操作も別途指示を待つ。
- 開発は毎日行う必要はなく、ユーザーの都合に合わせて進める。1回の作業は原則一つのDayを対象とし、実装・設定・設計などの成果物とMarkdown記事をセットで作成する。
- 各Dayで検証を終えたらレビュー待ちにして停止する。対象Dayへの明示的な「レビューOK」とmainへのマージを経て、次のDayへ進む。
- 次のDayへの着手には実装完了、必要な動作確認、記事Markdownの完成、レビュー承認が必要。Qiitaへの投稿・予約登録・公開完了は条件に含めない。修正指示はコードと記事の両方に反映する。
- 開発日と公開日は別に扱う。公開予定日は2026年12月1日〜25日に固定し、Day番号と日付を対応させる。日本時間（Asia/Tokyo）で管理し、公開時刻は未設定。予定日前に全体公開しない。
- 採用するDayに公式仕様とMiniStackで確認できる範囲を調べ、決定事項を記録する。AWS検証環境には[CloudFormation](AWS_INFRASTRUCTURE.md)を採用した。
- 公開予定に合わせるために検証やレビューを省略しない。開発範囲・開発日程の変更はユーザーと調整し、公開が遅れても固定の公開予定日は書き換えず実績と分けて記録する。

## Day 0：Day 1までの準備（Qiita向け追加記事）

プロジェクトの配置、開発・記事・レビュー・公開ルール、Gitの初期設定、業務前提、GitHub連携手順を [DAY0_SETUP.md](DAY0_SETUP.md) にまとめ、公開向けの本文を [Day 0記事](../qiita/day00-project-setup-and-github.md) に作成する。個人環境の詳しい認証・復旧記録はローカル専用資料で管理する。

Day 0は本編25記事とは別の追加記事とし、公開日は未定。`feature/day00` で資料と記事を作成し、匿名化と検証を終えたらレビュー待ちにする。個人側の公開用リポジトリは作成済みで、記事には確定したURLを掲載する。Qiitaへの投稿操作は別途の明示的な指示を必要とする。承認後のmainへのマージとユーザーのDay 1開始指示を経てDay 1へ進む。

## Day 1〜25の到達点

Day 1の成果物は [要件定義](REQUIREMENTS.md)、[全体設計](ARCHITECTURE.md)、[設計確認記録](DAY1_REVIEW.md)、[記事本文](../qiita/day01-requirements-and-architecture.md) に記録する。Day 2の導入・起動手順は [DEVELOPMENT.md](DEVELOPMENT.md)、確認結果は [DAY2_REVIEW.md](DAY2_REVIEW.md)、本文は [Day 2記事](../qiita/day02-nextjs-python-development-environment.md) に記録する。Day 3の比較と環境構築は [LOCAL_AWS.md](LOCAL_AWS.md)、確認結果は [DAY3_REVIEW.md](DAY3_REVIEW.md)、本文は [Day 3記事](../qiita/day03-ministack-localstack-local-aws.md) に記録する。Day 4の成果物は [保存設計](DATA_MODEL.md)、[API仕様書](API_CONTRACT.md)、[確認記録](DAY4_REVIEW.md)、[記事](../qiita/day04-data-model-and-api-contract.md) に記録する。以下の後続Dayでは、当初のLocalStack案をDay 3のMiniStack構成で検証する。

Day 5は [API基盤](API_FOUNDATION.md)、[コマンド解説](DAY5_COMMANDS.md)、[確認記録](DAY5_REVIEW.md)、[記事](../qiita/day05-fastapi-foundation-and-tests.md) に記録する。

Day 6は [保存仕様](PERSISTENCE.md)、[各コマンドの解説](DAY6_COMMANDS.md)、[確認記録](DAY6_REVIEW.md)、[記事](../qiita/day06-ministack-persistence-and-seed-data.md) に記録する。

Day 7は [商品API](PRODUCT_API.md)、[各コマンドの解説](DAY7_COMMANDS.md)、[確認記録](DAY7_REVIEW.md)、[記事](../qiita/day07-product-master-api.md) に記録する。商品仕様で必須の要求キー・版条件・一覧継続を今回実装し、売上側の再送・期間横断カーソルはDay 8〜10で扱う。

Day 8は [売上登録仕様](SALE_REGISTRATION.md)、[各コマンドの解説](DAY8_COMMANDS.md)、[確認記録](DAY8_REVIEW.md)、[記事](../qiita/day08-sales-registration-and-amount-calculation.md)に記録する。登録時の再送は今回実装し、検索/詳細はDay 9、訂正/取消はDay 10で扱う。

Day 9は [検索仕様](SALE_QUERIES.md)、[各コマンドの解説](DAY9_COMMANDS.md)、[確認記録](DAY9_REVIEW.md)、[記事](../qiita/day09-sales-search-detail-and-pagination.md)に記録する。検索・詳細は今回実装し、訂正・取消・履歴参照はDay 10で扱う。

各行の実装成果物と記事の両方が完成し、確認項目の結果を記録できた時点でレビューを依頼する。

| Day | 公開予定（JST） | 開発テーマ | 実装・設定・設計の成果物 | 確認項目 |
| --- | --- | --- | --- | --- |
| 01 | 2026-12-01 | 売上管理システムの要件と全体設計を決める | 利用者・ユースケース・対象範囲・構成図・設計判断。金額、税、日付、売上の状態を定義 | 25日で扱う範囲と各機能の受け入れ条件を説明できる |
| 02 | 2026-12-02 | Next.jsとPythonの開発環境をそろえる | ディレクトリ構成、採用バージョン、依存管理、ロックファイル、環境変数の見本 | 手順に従って依存関係を導入でき、秘密情報が含まれない |
| 03 | 2026-12-03 | MiniStackとLocalStackを比較してローカルAWS環境を作る | 比較条件、Docker構成、ヘルスチェック、ローカル専用接続設定、起動・停止手順 | 起動・停止・再作成、DynamoDB/S3/Cognito、状態保持と接続先の分離を確認できる |
| 04 | 2026-12-04 | 売上データとAPI仕様を設計する | データモデル、DynamoDB等のアクセスパターン、API仕様、エラー形式、サンプルデータ | 検索・集計・訂正を含む主要な操作とデータの整合性を確認できる |
| 05 | 2026-12-05 | Python APIの土台とテストを作る | APIフレームワークの確定、ヘルスチェック、設定読込、例外処理、テスト環境 | 正常系・異常系の応答とAPI起動を検証できる |
| 06 | 2026-12-06 | MiniStackにデータを保存する | テーブル等の初期化、リポジトリ層、架空データ投入・リセット手順 | MiniStackへの読み書き、初期化の再実行、データ保持方針を確認できる |
| 07 | 2026-12-07 | 商品マスタのAPIを作る | 商品の登録・一覧・更新・無効化、入力検証 | 重複、不正価格、存在しないID、無効商品を検証できる |
| 08 | 2026-12-08 | 売上登録APIと金額計算を作る | 売上と明細の登録、税込整数単価×整数数量と合計、計上日、原子的保存・再送 | 金額・型・JST日付の境界、不正入力、部分保存と二重登録を防ぐ動作を検証できる。税額内訳・丸めは対象外 |
| 09 | 2026-12-09 | 売上の検索・詳細・ページングを作る | 売上一覧、詳細、日付・商品などの絞り込み、ページング | 日付の境界、空結果、複数ページの重複・欠落を検証できる |
| 10 | 2026-12-10 | 売上の訂正と取消を安全に扱う | 訂正・取消、状態遷移、重複送信と同時更新への対策 | 無効な状態遷移と競合を拒否し、計上額が一致する |
| 11 | 2026-12-11 | Next.jsの画面とAPI接続を整える | 共通レイアウト、ナビゲーション、APIクライアント、環境設定 | APIに接続でき、読込中・空状態・通信エラーを表示できる |
| 12 | 2026-12-12 | 商品マスタの管理画面を作る | 商品一覧、登録・編集フォーム、無効化の操作 | 正常入力・不正入力・APIエラー時の操作を確認できる |
| 13 | 2026-12-13 | 売上登録フォームを作る | 明細の追加・削除、入力検証、金額表示、登録結果 | 画面の金額とAPIの確定金額が一致し、重複送信を防げる |
| 14 | 2026-12-14 | 売上一覧・詳細・訂正・取消の画面を作る | 検索、ページング、詳細、訂正・取消のUI | 登録から検索・訂正・取消まで一連の操作ができる |
| 15 | 2026-12-15 | 日別・月別・商品別の売上を集計する | 集計API、期間と取消の扱い、日別・月別の切り替え、集計処理のテスト | 過去の指定日・月を含む架空の既知データに対して日付境界と集計金額が一致する |
| 16 | 2026-12-16 | 売上ダッシュボードを作る | 主要指標、日別・月別推移、商品別表示、過去を含む期間選択 | 日別・月別の表示を切り替えられ、指標が集計APIと一致し、ゼロ件・読込中・エラーも扱える |
| 17 | 2026-12-17 | CSVを出力してS3に保存する | CSV生成、保存・取得処理、MiniStackのS3連携、ダウンロードUI | 文字コード、項目、金額、アクセス範囲、数式としての誤解釈対策を確認できる |
| 18 | 2026-12-18 | CSV取り込みとエラー表示を作る | UTF-8の専用5列、行検証、20明細/5売上の原子的登録、外部ID重複対策、画面 | 全行検証・全新規分の一括保存・再送・別キーの重複防止を検証できる |
| 19 | 2026-12-19 | 認証とアクセス制御を追加する | Cognito等の認証方式の確定、ログイン、APIの認証・権限検証 | 未認証・権限不足・期限切れを拒否する。ローカルで検証できない点を明記する |
| 20 | 2026-12-20 | 一連の売上操作を自動テストする | 結合・E2Eテスト、テストデータ、起動手順、記事の再現性確認 | 商品作成から売上登録・集計・CSVまでを自動または記録付きで確認できる |
| 21 | 2026-12-21 | CIでコードと記事の品質を確認する | lint・型チェック・テスト・ビルド・Markdown確認のCI設定 | ローカルで必要なチェックが通り、CIの実行結果または未実行理由を記録する |
| 22 | 2026-12-22 | AWSインフラをIaCで定義する | API・データ・認証・フロント配信のIaC、最小権限、環境分離、費用・削除手順 | 構文と計画差分を検証し、作成対象を説明できる。適用前に許可を確認する |
| 23 | 2026-12-23 | AWSへデプロイして実環境を検証する | 許可された環境へのデプロイ、環境設定、CORS、HTTPS、疎通・撤去手順 | 認証から売上操作まで実環境で確認し、MiniStackとの差分を記録する |
| 24 | 2026-12-24 | 監視・セキュリティ・復旧手順を整える | ログ・監視・通知設定、秘密情報管理、バックアップ・復旧、運用手順 | エラー検知、権限制御、復旧手順を検証し、未確認項目を明示する |
| 25 | 2026-12-25 | 最終確認と25日間の振り返り | 最終受け入れ確認、README更新、運用・撤去手順、残課題と改善計画 | 新規環境向け手順、主要ユースケース、25記事の整合と公開状況を確認できる |

## 成果物の置き場所

配置先はすべてプロジェクトルート `AdventCalendar_2026/sales-manager-dashboard/` からの相対パスとする。以下は今後の作成予定であり、初期設定で作成済みという意味ではない。

| 内容 | 配置予定 |
| --- | --- |
| Next.jsアプリ | `apps/web/` |
| Python APIとテスト | `apps/api/` |
| MiniStack・LocalStack比較・AWS IaC | `infra/` |
| 全体の結合・E2Eテスト | `tests/` |
| 設計判断・操作手順 | `docs/` |
| Qiita記事 | `qiita/dayNN-<topic>.md` |

## 計画変更と実環境の扱い

機能や構成を見直す場合は、影響するDayと記事の変更点を示し、進捗にも記録する。完了済み・承認済みの履歴は消さない。

AWS実環境での作業には、対象アカウント・リージョン・構成差分・費用・後片付けを示し、許可を確認する。許可や環境が用意できない場合、IaCの作成・検証など独立して進められる範囲を実施し、実環境確認を未完了として残す。未実施のデプロイや復旧検証を記事で成功したように扱わない。

Day 25の完成は、記事の投稿・更新・予約登録・全体公開の許可にはならない。記事は下書きから作成し、Qiita操作は明示的に許可された範囲でのみ行う。予約登録にはQiita公式のAdvent Calendar予約投稿機能を優先し、対象日と登録結果を記録する。登録失敗・確認不能の場合は未登録として報告し、公開予定日と実績を分けて管理する。

Day 10の成果物は[訂正・取消仕様](SALE_CHANGES.md)、[コマンド解説](DAY10_COMMANDS.md)、[確認記録](DAY10_REVIEW.md)、[記事](../qiita/day10-sales-correction-and-cancellation.md)。Day 4の保存設計を実装し、日付移動・状態・履歴・同時更新・再送を検証した。

Day 11の成果物は[画面・通信仕様](WEB_FOUNDATION.md)、[コマンド解説](DAY11_COMMANDS.md)、[確認記録](DAY11_REVIEW.md)、[記事](../qiita/day11-nextjs-layout-and-api-client.md)。ホームと接続確認、ナビゲーション、読込中・空結果・失敗・更新を実装した。

Day 12の成果物は[商品画面仕様](PRODUCT_UI.md)、[コマンド解説](DAY12_COMMANDS.md)、[確認記録](DAY12_REVIEW.md)、[記事](../qiita/day12-product-management-ui.md)。商品一覧・登録・編集・利用状態と再送・競合を扱う。

Day 13の成果物は[売上登録画面仕様](SALE_UI.md)、[コマンド解説](DAY13_COMMANDS.md)、[確認記録](DAY13_REVIEW.md)、[記事](../qiita/day13-sales-registration-form.md)。商品選択・複数明細・金額プレビュー・登録と再送を扱う。Day 13はPR #12・day13タグで完了。

Day 14の成果物は[売上管理画面仕様](SALE_MANAGEMENT_UI.md)、[コマンド解説](DAY14_COMMANDS.md)、[確認記録](DAY14_REVIEW.md)、[記事](../qiita/day14-sales-management-ui.md)。検索・詳細・履歴・訂正・取消を扱う。Day 14はPR #13・day14タグで完了。

Day 15の成果物は[集計API仕様](REPORTS.md)、[コマンド解説](DAY15_COMMANDS.md)、[確認記録](DAY15_REVIEW.md)、[記事](../qiita/day15-sales-aggregation-api.md)。日別・月別・商品別、取消・訂正・件数・ゼロ補完を扱う。Day 15は承認・マージ済み。Day 16の成果物は[ダッシュボード仕様](DASHBOARD.md)、[コマンド解説](DAY16_COMMANDS.md)、[確認記録](DAY16_REVIEW.md)、[記事](../qiita/day16-sales-dashboard.md)。Day 16は承認・マージ済み。Day 17の[CSV仕様](CSV_EXPORTS.md)、[コマンド解説](DAY17_COMMANDS.md)、[確認記録](DAY17_REVIEW.md)、[記事](../qiita/day17-csv-export-and-s3.md)は承認・マージ済み。Day 18の[CSV取り込み仕様](CSV_IMPORTS.md)、[コマンド解説](DAY18_COMMANDS.md)、[確認記録](DAY18_REVIEW.md)、[記事](../qiita/day18-csv-import-validation-and-duplicates.md)は承認・マージ済み。Day 19の[認証仕様](AUTHENTICATION.md)、[コマンド解説](DAY19_COMMANDS.md)、[確認記録](DAY19_REVIEW.md)、[記事](../qiita/day19-cognito-authentication-and-access-control.md)は承認・マージ済み。

Day 22〜23ではセッションの共有保存先を用意し、Secure Cookie・HTTPS・Cognito/JWKS・IAMを設定して東京の検証環境で動作を確認した。ローカル用の構成は本番に流用しない。
