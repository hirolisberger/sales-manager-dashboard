# Day 23の検証記録

2026-12-18（日本時間）。`feature/day23` で実装中。[ローカル検査](DAY23_COMMANDS.md)は完了。[実AWSでの検証](DAY23_AWS.md)は対象環境と許可の確認待ち。[Qiita原稿](../qiita/day23-ministack-to-aws-lambda.md)は作業版で、公開予定日は2026-12-23。Day 23全体のレビュー依頼は保留している。

## ローカルで確認できたこと

| 検査 | 確認結果 |
| --- | --- |
| Python | 691件成功と別途10 subtests。うち[Lambda向け追加試験](../apps/api/tests/test_lambda_handler.py)16件 |
| Web | Node 529件成功。うち[デプロイ設定、Origin、セッション、同期呼び出し](../apps/web/tests/aws-runtime.test.ts)5件。型検査、Biome成功 |
| 既存API仕様・静的検査 | 仕様6グループ、Ruff、actionlint、東京向けcfn-lintが成功 |
| [関数間の受け渡し](../scripts/verify_day23_lambda.py) | Web側のInvokeをプロセス間通信に置き換えて検査。MangumからFastAPIへ渡し、実際のMiniStackで業務シナリオ8件成功 |
| [セッション](../scripts/day23_sessions.mjs) | MiniStackの一時テーブルで異なる2クライアントから作成・取得・削除・削除後の参照を確認 |
| [従来の結合検査](../scripts/verify_day20_e2e.py) | ローカルHTTP 8項目、Chrome本番ビルド4シナリオ成功。1365pxと390px |
| [コンテナ](../scripts/verify_day23_images.sh) | linux/amd64で両方ビルド成功。外部ネットワークなし、読み取り専用でAPIのヘルスチェック・設定不足の拒否、Webのログイン画面・静的CSV・Originなしの拒否を確認 |
| 依存 | npm ciを空の一時ディレクトリで確認。既存のsemver 7.8.5の[アドバイザリ](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)に対応し、ロックを7.8.6に更新。npm audit --omit=devの再検査は検出0件 |

初回のコンテナ検査ではセッションCookieがない場合にもAWS設定の読み込みが走り、ログイン画面でエラーが出た。Cookieがなければ未ログインを返すように修正し、依存更新後にも再ビルドして再確認した。

検証専用のComposeプロジェクトで作成したMiniStack、ボリューム、一時テーブル、バケット、ユーザープール、E2E用の一時サーバーを片付けた。通常のComposeプロジェクトのデータは操作していない。配備候補のローカルイメージ2本は保持している。

## 実装上の確認点

- [APIのエントリーポイント](../apps/api/src/sales_manager_api/lambda_handler.py)だけが実AWSの設定を照合して署名鍵を取得する。ローカル実行で `APP_ENV=aws` だけを指定しても認証は有効にならない。
- [Webからの呼び出し](../apps/web/src/lib/aws-runtime.ts)は宛先関数を固定し、SDKでの自動再試行を抑える。APIへの転送は許可したヘッダーだけに絞る。セッションIDのハッシュで取得し、TTLの削除を待たずに期限を判定する。
- [API用](../infra/aws/api.Dockerfile)と[Web用](../infra/aws/web.Dockerfile)のイメージを別々に作り、ビルド対象ファイルを制限した。実際のIAM権限やECRからの取得は未検証。
- 実AWSでの試験は専用の架空データに限る。初回パスワード変更・追加チャレンジはアプリの外で解決する必要がある。ログイン回数制限はプロセスごとで、全実行環境を通じた制限は未実装。

## 実AWSで残る確認

- [ ] 対象アカウント、認証方式、権限、予算通知、稼働期間と撤去方針を確認する。
- [ ] 変更セットと実リソースの差分を確認し、承認された範囲で保存先・ECR・関数を準備する。
- [ ] 公開前に関数の起動、実行ロール、認証拒否、Cognitoユーザーとグループを確認する。
- [ ] 公開許可を確認してからHTTPS・Origin・Cookie、ログイン、商品、売上、訂正・取消、集計、CSVを検証する。
- [ ] 公開停止、残存資源と料金を確認し、実測した結果のみを原稿に追記する。

AWS操作やQiita投稿は未実施。Day 24はDay 23の検証、レビュー承認、マージ、開始指示を待つ。
