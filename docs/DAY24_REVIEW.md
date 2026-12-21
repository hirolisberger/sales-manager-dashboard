# Day 24　監視・セキュリティ・復旧の検証記録

2026-12-21（日本時間）。`feature/day24` で実装・ローカル検証完了、レビュー承認・マージ済み。[記事原稿](../qiita/day24-operations-monitoring-and-recovery.md)は2026-12-24公開予定。Qiita操作は未実施。

## レビュー手順

1. [記事](../qiita/day24-operations-monitoring-and-recovery.md)でDay 23に起きた503をどう調べるか確認する。
2. [コマンド](DAY24_COMMANDS.md)をターミナルCで実行する。異常と復帰の通知が各1件で、復元先の版2と元表の版3が異なることを確認する。
3. [運用手順](DAY24_OPERATIONS.md)で、アプリの修正・売上1件の訂正・別テーブルへの復元をどのように使い分けるか確認する。AWSへのログインや再公開は不要。

## 変更と検証

macOS、Python 3.14.9、uv 0.13.6、Boto3 / botocore 1.43.121、cfn-lint 1.63.0、MiniStack 1.5.33。公式資料の確認日は2026-12-21。参照先は[運用手順](DAY24_OPERATIONS.md)と記事内に記載した。依存バージョン、アプリ用スタックのテンプレート、実行ロール、Web、API仕様書は変更していない。

| 対象 | 実施内容と結果 |
| --- | --- |
| [APIの入口](../apps/api/src/sales_manager_api/lambda_handler.py)と[要求ログ](../apps/api/src/sales_manager_api/middleware.py) | APIの5xxにつき1行のJSONを出す。DynamoDBのQuery失敗を模擬して503と要求IDの一致を確認し、200への復帰・401・403で5xx用ログが出ないことを確認。例外の本文、入力、任意のHTTPメソッドを記録しないテストを追加 |
| [監視テンプレート](../infra/aws/monitoring.yaml) | 既存スタックと別のYAML。ログフィルター1件、アラーム5件、既存の同一リージョン・アカウントのSNSトピックへの通知設定。東京向けのcfn-lintと、関数名・しきい値・送信先・権限を検査する[テスト](../scripts/test_day24_operations.py)に成功 |
| [ローカル検証](../scripts/verify_day24_operations.py) | 200、401、503、503、200のモデルで `ALARM` と `OK` の2件。MiniStackのSNSからSQSへこの順で配信・受信。実メールや外部通知は送っていない |
| バックアップと復元 | 一時テーブル上で1,430円を880円へ訂正。バックアップ後に取消。別テーブルへ復元し、売上本体・日別コピー・商品・コード予約・履歴・再送記録等の全11項目が取得時と一致。登録と訂正の操作者、理由、変更前後を検査。別店舗のキーを拒否 |
| 復元後の処理 | 元表は版3・取消済み・集計0円。復元先は版2・日別880円・再生成CSV2明細880円。初回と同じ登録を再送すると初回の応答を返し、復元先も元表も不変。S3の実ファイルの復元は含まない |
| コマンドと後片付け | 手順書の対象テスト62件成功。記事のシェル3ブロックを専用のComposeプロジェクトで実行。記事のYAML抜粋をテンプレートと照合し、JSON例を解析。試験後の照会では一時テーブル、バックアップ、トピック、購読、キューが各0件。最後に専用のコンテナ・ボリュームを片付けた |
| 回帰試験 | [Day 23のローカル結合](../scripts/verify_day23_lambda.py)でMiniStackと関数間の8項目・共有セッション成功。全体のPythonテスト、Ruff、API仕様、テンプレート、文書・ワークフロー検査は下記を参照 |

### 全体検査の再実行

リポジトリ直下でuvをPATHに通し、[確認コマンド](DAY24_COMMANDS.md)の準備を済ませた環境で実行する。API仕様の検証には `--group contracts` が必要。

```sh
uv run --project apps/api --locked pytest apps/api/tests scripts -q
uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
uv run --project apps/api --locked python scripts/verify_day22_infra.py
uv run --project apps/api --locked python scripts/check_documents.py
```

Pythonは974件と10 subtests、API仕様は6グループが成功。Ruff、東京向けのcfn-lint、既存スタックの段階別差分、actionlint、公開候補Markdown 106本・相対リンク661件・シェル405ブロックの検査にも成功した。

[CI](../.github/workflows/ci.yaml)にも監視用テンプレートの検査とMiniStackでの通知・復元試験を追加。実AWSの認証は不要。

## 未検証の範囲と判断

- MiniStackで `TestMetricFilter` を呼ぶと `InvalidOperationException` になったため、判定は単純化したモデルで検査した。CloudWatchが実ログを抽出してSNSに送る部分、欠損・遅延時の挙動、通知先での着信は未検証。モデル上の `OK` は復旧の証明にならない。
- オンデマンドバックアップの試験は書き込みを止めた少量の架空データで実施した。実AWSのPITR、実際の復元点・復旧時間、大規模データ、復元表への切り替えと切り戻し、S3の自動削除・鍵の更新は未検証。
- Day 23の検証用AWS環境は非公開のまま。新しいAPIイメージや監視スタックの配備、IAM変更、Cognitoの無効化、AWS実環境の照会・削除は行っていない。Day 25の作業完了までは検証ユーザーと既存の権限を保持する。
- 記事の公開前にタグを使ったリンクを確認する。

## 承認とマージ

2026-12-21にレビュー完了と[PR #23](https://github.com/hirolisberger/sales-manager-dashboard/pull/23)のマージを確認。記事に「はじめに」を加えた `c030b87` とマージコミット `eb7d74d` は同一ツリー。[提出版](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/50779441580)、[PR](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/50783975337)、[main](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/50783998256)のCIはすべて成功。[day24タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day24)は同じマージコミットを参照し、`feature/day24` も保持した。
