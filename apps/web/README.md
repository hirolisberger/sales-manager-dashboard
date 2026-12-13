# 売上管理のNext.js画面

Day 11では共通レイアウト・ナビゲーション・商品3件の参照・API接続確認と、読込中/空結果/通信失敗/更新を実装した。Day 12では商品一覧・登録・編集・無効化・再有効化と、入力エラー・再送・競合対応を追加した。Day 13では計上日・複数明細・金額プレビュー・登録・再送の画面を追加した。Day 14では売上検索・詳細・履歴・訂正・取消を追加した。Day 16では売上ダッシュボードを追加した。認証の画面は後続Day。

プロジェクトルートから、Node.js 24.22.2を選択したターミナルで実行する。

```sh
npm --prefix apps/web ci
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev
```

API_BASE_URLはNext.jsサーバー専用で、Day 11はloopbackのHTTPだけを許可する。APIは別ターミナルで起動する。詳細な準備・コマンドの意味は[DAY11_COMMANDS.md](../../docs/DAY11_COMMANDS.md)、責務と表示の仕様は[WEB_FOUNDATION.md](../../docs/WEB_FOUNDATION.md)、検証は[DAY11_REVIEW.md](../../docs/DAY11_REVIEW.md)を参照する。

testはNode標準テスト、lintはBiome、typecheckはtsc、本番build/startもnpm scriptsで実行する。依存バージョンはpackage-lock.jsonで固定する。参照はServer Components、変更は同一originのRoute HandlerからAPIを呼び、ブラウザーへ接続先や秘密情報を公開しない。Day 19で認証を追加したが、共有セッション・HTTPS等の本番構成は未検証のため、引き続きローカル確認用として扱う。

Day 12の手順は[DAY12_COMMANDS.md](../../docs/DAY12_COMMANDS.md)、画面仕様は[PRODUCT_UI.md](../../docs/PRODUCT_UI.md)、検証は[DAY12_REVIEW.md](../../docs/DAY12_REVIEW.md)。ブラウザーで/productsから操作できる。

Day 13の手順は[DAY13_COMMANDS.md](../../docs/DAY13_COMMANDS.md)、画面仕様は[SALE_UI.md](../../docs/SALE_UI.md)、検証は[DAY13_REVIEW.md](../../docs/DAY13_REVIEW.md)。ブラウザーで/sales/newから操作できる。BigIntを使うためTypeScriptのtargetはES2020。依存とロックは変更していない。

Day 14の手順は[DAY14_COMMANDS.md](../../docs/DAY14_COMMANDS.md)、仕様は[SALE_MANAGEMENT_UI.md](../../docs/SALE_MANAGEMENT_UI.md)、検証は[DAY14_REVIEW.md](../../docs/DAY14_REVIEW.md)。/salesで検索し、詳細から訂正・取消へ進める。

Day 16は/dashboardで期間・日別/月別・商品を選び、主要指標・推移・商品別売上を確認する。[手順](../../docs/DAY16_COMMANDS.md)、[画面仕様](../../docs/DASHBOARD.md)、[検証](../../docs/DAY16_REVIEW.md)を参照。

Day 17は/exportsとダッシュボードからCSVを生成・ダウンロードする。[手順](../../docs/DAY17_COMMANDS.md)、[CSV仕様](../../docs/CSV_EXPORTS.md)、[検証](../../docs/DAY17_REVIEW.md)を参照。同じ要求の再試行と、新しい時点の再出力を分ける。

Day 18は/importsへ専用CSVの選択・検証・確認登録・結果表示を追加する。入力エラー、状態変更、通信失敗の再試行を区別する。[手順](../../docs/DAY18_COMMANDS.md)、[CSV取り込み仕様](../../docs/CSV_IMPORTS.md)、[結果](../../docs/DAY18_REVIEW.md)を参照。

Day 19は/loginとサーバー側セッションを追加し、各業務ページ・Route Handlerで認証を確認する。JWTはサーバーのメモリー、Cookieは不透明IDのみ。同一originの書込制限も維持する。[手順](../../docs/DAY19_COMMANDS.md)、[仕様](../../docs/AUTHENTICATION.md)、[結果](../../docs/DAY19_REVIEW.md)を参照。Node.js再起動でログインし直す。共有保存先とSecure Cookieは公開配備前に整える。
