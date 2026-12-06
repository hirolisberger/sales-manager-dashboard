# Day 15：日別・月別・商品別集計の検証・レビュー

確認日2026-12-06（Asia/Tokyo）。ユーザーがPR #13のマージと文書レビュー完了、Day 15開始を明示した。PR #13は2026-12-06T11:26:40+09:00にマージ済み、cf2b094dc4d773bb5f8a4ef4c713aebf5a0ac429。提出6a00fe5とツリーが一致し、ローカルmainをff-only同期、同マージへday14注釈タグを作成・pushした。feature/day14を保持し、同mainからfeature/day15を作成した。

**Day 15はレビュー承認・mainマージ・day15タグのpush済み。** 以下の提出時点の検証内容は保持し、末尾に完了情報を追記する。Qiita操作は行わない。MiniStack表記修正の独立ブランチも今回に含めない。

## ファイルと内容

| 対象 | 内容 |
| --- | --- |
| apps/api/src/sales_manager_api/report_models.py | API仕様に沿う日別/月別・商品別、整数上限と行数制限 |
| apps/api/src/sales_manager_api/reports.py | 条件検証、日付コピーの読取、ゼロ補完・件数・商品条件、予算、不整合/重複検出 |
| apps/api/src/sales_manager_api/report_routes.py・app.py | 集計2操作のルート追加、既存local/test/SDK境界の再利用 |
| apps/api/tests/test_reports.py | 集計75件 |
| apps/api/tests/test_api.py | 未実装404の確認先を集計から未実装のCSVへ変更 |
| scripts/verify_day15_reports.py | 実Uvicorn/HTTP・MiniStack、自動検証とレビュー用データ準備 |
| docs/contracts/openapi.yaml | 実装範囲・意味・処理上限、SalesReport最大366行・ProductReport最大1,000行 |
| [仕様](REPORTS.md)・[コマンド](DAY15_COMMANDS.md)・[記事](../qiita/day15-sales-aggregation-api.md) | 実装と再現方法、結果と制限 |

共有資料にDay 14の承認・PR #13・day14タグを補完する。Next.js、商品/売上の保存処理、依存/ロック、Compose/infra、Day 0〜14記事本文は変更しない。既存の個人用接続記録・実Auth Token・環境設定は保持する。

## 単体・回帰・静的検証

| 実行 | 結果 |
| --- | --- |
| uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q | 412件成功。既存337＋集計75 |
| uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts | 成功 |
| uv run --project infra/local-aws --group contracts --locked python scripts/verify_day04_contract.py | YAML・全15操作・独立した期待値の6グループ成功 |
| uv build --project apps/api --out-dir .cache/day15-dist --offline | sdist/wheel生成成功、新規集計3モジュールの収録確認 |

追加75件では次を確認する。

- 日別/月別のゼロ補完・昇順・日付両端、取消除外、日別と月別の金額/数量/件数の一致。
- 商品別の金額・数量と、全体件数が商品別件数の合計ではないこと。同一商品の複数明細は1件、0円も数量・件数を保持。
- 商品指定・未知商品、商品マスタを読まないこと、他店舗が混入しないこと。
- 必須日付/単位、実在しない日付、未知/重複条件、status/cursor/limitの拒否、366日と367日、未来期間、年1/9999、月/年境界。
- 小さな内部ページと人工的な空ページでも、継続キーがある限り読む。
- Query・売上・商品種類の予算と、ちょうど上限での成功。上限超過で部分合計を返さない。
- Counterで安全な整数上限ちょうどと1超過、HTTPへ変換した整数上限エラー。整数上限の試験は単体で作った条件であり、実データを上限まで投入した結果ではない。
- 保存された日付コピーの金額・型・順序・キーの不整合、同じ売上IDの二重出現、SDKエラーの非表示。
- awsモードでSDK生成前に拒否する。実AWS接続は行わない。

Next.jsのソースを変更していないため、画面のビルド/ブラウザー試験は今回の対象にしていない。既存のPython全体を回帰確認した。

## 実Uvicorn・HTTP・MiniStack：10項目

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day15_reports.py
```

1. 空結果の日別4日ゼロ補完・商品別rows=[]。
2. 年をまたぐ両端を含む日別/月別/商品別の金額・数量・件数と0円取引。
3. 商品明細だけの集計、未知商品で0件。
4. 数量訂正後と取消除外後、3種類の集計が1,430円・数量4・3件で一致。
5. マスタの改名・無効化で過去の集計額が変わらない。
6. 計上日を期間外へ移すと旧日付の集計から外れる。
7. 同日に101売上を登録し、内部Queryの複数ページを読む。
8. 同一SKUの複数行を1売上として数える。
9. 単位・期間・未知/重複条件の拒否と共通エラーのAPI仕様。
10. 実MiniStackで366日の空集計を完了し、366行をゼロ補完する。

結果は.cache/day15-live/result.json。全て実Uvicornの専用ポートへHTTPで送信し、成功・エラー本文をYAMLのスキーマでも照合する。ランダムなsales-manager-test-day15-*新規テーブルを使い、自分の一時API・一時テーブルだけを成功/失敗時とも後片付けする。既存MiniStack・既存API・他のテーブルを停止/削除しない。実AWSの1MiB境界・障害・性能の検証ではない。

## 手動レビュー用データとコマンド

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day15_reports.py --prepare-review
```

専用sales-manager-test-day15-reviewへ架空データを準備し、一時APIは終了してテーブルを残した。商品/売上IDと期待値は.cache/day15-review-fixtures.json。再実行時にprepared=falseで既存テーブルを保持し、再投入・削除をしないことも確認した。

[手順書](DAY15_COMMANDS.md)のcurl例は、専用ポートのAPIへポートだけを置き換えて9要求を実行した。日別/月別/商品別1,430円、紅茶330円、空結果、意図した422を照合し、手動のAや8000番は変更しない。結果は.cache/day15-command-check-result.json。

## レビュー項目と制限

- 手順書で3種類の集計1,430円・数量4・売上3件、紅茶だけ330円、取消除外と0円の件数を確認してほしい。
- 商品別件数の合計4件と全体3件の違い、月別が期間内だけを対象にすること、空結果のゼロ補完、記事とコマンドの一致が対象。
- レビュー用データを変更した場合は期待値も変わる。準備コマンドを再実行しても元へ戻さない。
- 1要求最大1,000 Query・50,000売上・商品別1,000種類。上限は応答時間/RCU/費用の保証ではない。事前集計・キャッシュ・自動再試行は導入しない。
- 強い整合性のQueryも複数日/ページの同一時点性を保証しない。同じIDの二重出現は拒否するが、同時更新の欠落検出を保証しない。
- 実AWS・認証/権限・配備・負荷/費用・実AWSの1MiB境界は未検証。ダッシュボードはDay 16。
- day15タグは承認・PRマージ後に作成し、記事公開前に予定リンクを確認する。

既知の実装・検証の失敗は残っていない。対象コミット・pushは確定後に追記する。PR作成・マージは既定どおりユーザーのブラウザー操作へ引き継ぎ、Day 16へは承認前に進めない。

## 最終確認

最終モデルでPython412件・Ruff・sdist/wheel生成、実Uvicorn/HTTP・MiniStack10項目が成功した。新規集計3モジュールのwheel収録も確認。レビュー用データ準備と再実行時の保持、手順書3シェルブロックのcurl9要求の成功・期待値を確認した。

公開68Markdown・相対リンク379件・シェル224ブロック、YAML/JSON構文、実Auth Token一致検査、個人情報パターン、私用3ファイルのGit除外、git diff --checkが成功。Gitleaks 8.30.1で今回の公開候補195ファイルを検査し検出0件。検査用コピーは削除した。履歴全体を今回再監査した結果ではない。

既存の個人用接続・環境ファイルは退避時のハッシュ/権限と一致。一時Day 15テーブル0件、レビュー用テーブル保持とMiniStack running/healthyを確認。Next.js・依存/ロック・Compose/infra・Day 0〜14記事本文は基点mainとの差分なし。API仕様YAMLには集計の説明と最大行数を反映した。

## レビュー提出対象

実装・記事・検証の対象コミットは7f5bf06ee3921fd8df27181fa66ddf83a3f81cf2。対象ハッシュの記録だけを別コミットにする。feature/day15をGitHubへpushし、既定どおりユーザーのブラウザーでmain向けPRを作成する。PRは未作成。タイトル・本文・作成リンクは.cache/day15-pr-title.txt、day15-pr-body.md、day15-pr-url.txtに用意する。承認前のmainマージ・day15タグ・Day 16・Qiita操作は行わない。

## 承認・PR・タグ（2026-12-06追記）

ユーザーがPR #14の文書レビュー完了とDay 16開始を明示。承認対象7f5bf06ee3921fd8df27181fa66ddf83a3f81cf2、提出513c2f581b67652c72d62ba4cf191f6faa156dfa。[PR #14](https://github.com/hirolisberger/sales-manager-dashboard/pull/14)は2026-12-06T20:37:30+09:00にマージ済みで、マージf6e382c4a611fc7cfc57126fe75caa0682b8e66aは提出とツリー一致。ローカルmainをff-only同期し、同コミットへ注釈付き[day15タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day15)を作成・pushした。feature/day15を保持し、同mainからfeature/day16を作成。この追記は完了記録のみで、Day 15の実装・記事本文は変更しない。
