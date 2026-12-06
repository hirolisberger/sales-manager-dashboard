# Day 16：売上ダッシュボードの検証・レビュー

確認日2026-12-06（Asia/Tokyo）。ユーザーが[PR #14](https://github.com/hirolisberger/sales-manager-dashboard/pull/14)の文書レビュー完了とDay 16開始を明示。PRは2026-12-06T20:37:30+09:00にマージ済み。f6e382c4a611fc7cfc57126fe75caa0682b8e66aと提出513c2f5のツリー一致を確認し、mainをff-only同期、同マージへday15注釈タグを作成・pushした。feature/day15を保持し、同mainからfeature/day16を作成。

**Day 16はレビュー承認・mainマージ・day16タグのpush済み。** 以下は提出時点の記録であり、末尾へ完了情報だけを追記する。Qiita操作は行わない。独立したdocs/publication-20261130も今回に含めない。

## 実装と変更ファイル

| ファイル | 内容 |
| --- | --- |
| apps/web/src/app/dashboard/page.tsx | 期間・商品・単位のGETフォーム、指標、商品別表、空/エラー/再取得 |
| apps/web/src/lib/report-input.ts | 入力・行・合計の実行時検証、BigIntの照合、座標変換 |
| apps/web/src/lib/report-client.ts / report-api.ts | 2本の集計GET、5秒・no-store、合計照合、安全なエラー |
| apps/web/src/components/report-chart.tsx | SVG・title/desc、正確な値はページの表で補足 |
| navigation.tsx / app/page.tsx / globals.css | 導線、現在位置、390pxのレイアウト |
| apps/web/tests/report.test.ts | 集計画面の入力・応答・金額・異常系78件追加 |
| scripts/verify_day16_web.mjs / verify_day16_live.py | 隔離Chrome、本番画面、実MiniStackと開発モード |
| [仕様](DASHBOARD.md) / [手順とコマンド](DAY16_COMMANDS.md) / [記事](../qiita/day16-sales-dashboard.md) | 再現方法・判断・検証範囲 |

README・AGENTS・計画・全体設計・web READMEとDay 15完了記録を更新。Pythonの業務処理・API仕様YAML・全依存/ロック・Compose/infra・Day 0〜15記事本文は変更しない。

## 検証コマンドと結果

プロジェクトルート、Node.js 24.22.2 / npm 11.19.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33、隔離プロファイルのheadless Google Chromeを使用。

| コマンド | 結果 |
| --- | --- |
| npm --prefix apps/web test | 402件成功（既存324＋追加78） |
| npm --prefix apps/web run lint | Biome成功、警告なし |
| npm --prefix apps/web run typecheck | ルート型生成・TypeScript成功 |
| npm --prefix apps/web run build | 本番ビルド成功、/dashboardは動的ルート |
| uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q | 412件成功 |
| uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts | 成功 |
| uv run --project infra/local-aws --group contracts --locked python scripts/verify_day04_contract.py | 6グループ成功 |
| node scripts/verify_day16_web.mjs | 擬似API・本番Chrome24項目成功 |
| uv run --project apps/api --locked python scripts/verify_day16_live.py | 実MiniStack・本番Chrome13項目＋隔離開発モード1項目、計14項目成功 |
| node scripts/verify_day11_web.mjs | ホームと共通部分の回帰12項目成功 |

上表のuvは.tools/uv/bin/uvを使い、UV_CACHE_DIRをプロジェクト内に設定する。結果は.cache/day16-unit.log、day16-types.log、day16-build.log、day16-python.log、day16-api-spec.log、day16-web/result.json、day16-live/result.json。自動検証は古い成功結果を開始時に削除する。

単体テストは366/367日・うるう日・年越し・年0001、既定JST期間・単位/UUID・重複/未知条件、空結果/0円売上、完全な期間行、商品件数の重複、整数型・上限・BigInt加算、2本の合計不一致、HTTP・不正JSON・通信・タイムアウト・安全な確認IDを確認する。

## ブラウザーで照合した内容

- 訂正前1,430円の売上を880円へ訂正し、別の660円売上を取り消す。550円売上と0円売上、期間外2件を加え、期間内**1,430円・3件・数量4**を表示。
- 日別は4行、月別は2025-12の880円と2026-01の550円。日付ゼロ補完、年越し、月の部分期間を確認。
- 商品別はコーヒー1,100円・3件・数量3、紅茶330円・1件・数量1。全体件数3を商品件数4と混同しない。
- 紅茶330円・1件・数量1、単位変更時の商品保持、無効商品の現在名と過去売上、未知商品IDの0件と選択保持を確認。
- 0円・1件の売上を空結果にしない。367日と重複条件は集計要求前に拒否。
- APIからの追加訂正後、更新ボタンで1,980円・3件・数量5へ変化。検証値へ戻す。
- SVGの説明・title、棒の数、正確な値の表、現在位置一つ、幅1365/390pxとページの横はみ出しなしを確認。
- 擬似APIでHTTP 503、予算超過、REPORT_CHANGED、2本の有効応答の合計不一致、行欠落、接続断、5秒超過を確認。失敗時は指標を表示せず、内部本文を出さない。
- 商品候補だけの503では有効な集計を維持してIDを表示し、復旧後の更新で名称が戻る。loading表示と成功への遷移、商品別要求にgroup_byを付けないことを確認。
- 本番ChromeのJavaScript例外0件、ブラウザーからPythonへの直接要求0件。実接続でも同じ主要操作を照合。
- 実検証の最後に環境ファイルを含まない作業コピーでnext devを起動し、同じデータの月別画面に1,430円・3件・数量4が表示されることをHTTPで照合。

SVGのtitleへ複数の子を渡した初期実装でReactの描画不一致を検出した。開発モードで原因を確認し、テンプレート文字列一つへ修正後、上記検証で解消した。検証のnavigateも、HTML文書の完了だけでなく共通loadingの終了を待ち、ストリーミング中のDOMを完成画面と誤認しない。

## 後片付けと制限

実検証は新規sales-manager-test-day16-ランダム名のテーブルだけを操作し、成功/失敗時に削除する。自分で起動したAPI・Next.js・Chromeを終了し、プロファイルと開発作業コピーを削除する。既存MiniStack・手動API・day15-reviewテーブル・ボリュームを変更しない。スクリーンショットとログは.cacheに保持しGit管理しない。

- 全体の同一時点性は保証しない。2本の合計が同じでも、同時更新による見逃しまで検出できるとはしない。
- 各集計要求5秒、商品候補最大1,000件・11要求・全体10秒。予算/上限は性能や費用の保証ではない。
- グラフの棒の高さは座標用の整数比。1円単位の正確な値は表で確認する。
- 実AWS・IAM・認証・配備、負荷・費用、他ブラウザー、スクリーンリーダー実機は未検証。現時点のAPIはlocal/test専用。
- CSV・S3連携はDay 17、認証はDay 19以降。今回は次のDayを実装しない。
- day16タグのリンクは予定。承認・PRマージ・タグpush後、Qiita公開前に確認する。

既知の実装・検証失敗は残っていない。PRは既定どおりユーザーのブラウザー作成へ引き継ぐ。レビュー対象ハッシュ・push・公開候補検査結果は確定後に追記する。

## 手順・公開候補・保全の追加確認

Day 15のprepare-reviewはprepared=falseを返し、既存データを保持した。手順書のcurl 2要求と画面URL6件を専用ポートへ向け、1,430円・紅茶330円・0円1件・空結果・367日エラーを照合した（.cache/day16-command-check-result.json、計8項目）。既存の8000/3000番は変更しない。1365/390pxの全画面スクリーンショットでグラフと表を目視確認した。

公開候補207ファイルをGitleaks 8.30.1の標準ルール・除外コメント無効・redact=100で検査し検出0件。実LocalStackトークンの実値照合、個人パス/メール・鍵のパターン検査、Git除外を確認した。記事・文書72本、相対リンク396件、シェル240ブロック、YAML/JSON構文とgit diff --checkも成功。検査用コピーは削除し、認証/環境ファイル4本は開始時のハッシュ・権限と一致、ローカル台帳のみ意図した更新を行った。検査範囲は今回の公開候補。履歴の書き換えは行わない。

Day 16一時テーブル0件と、Day 15レビュー用テーブルの保持を確認した。

## レビュー提出

実装・記事・検証の対象コミットは8ac2fbf2a1a5f551f6557952a7d8a98abc70ce09。このハッシュの記録だけを別コミットにする。feature/day16をGitHubへpushし、既定どおりユーザーのブラウザーでmain向けPRを作成する。PRは未作成。タイトル・本文・作成リンクは.cache/day16-pr-title.txt、day16-pr-body.md、day16-pr-url.txtに用意する。承認前のmainマージ・day16タグ・Day 17・Qiita操作は行わない。

## 承認・PR・タグ（2026-12-06追記）

ユーザーがPR #15の文書レビュー完了とDay 17開始を明示。承認対象8ac2fbf2a1a5f551f6557952a7d8a98abc70ce09、提出153a6d24097ceac3cdaabf041d9b3a1c4b271fc5。[PR #15](https://github.com/hirolisberger/sales-manager-dashboard/pull/15)は2026-12-06T21:22:32+09:00にマージ済み。マージ735311f3824ba8490f7a0e2e92609a69eb27c22bと提出のツリー一致を確認し、mainをff-only同期、同マージへ注釈付き[day16タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day16)を作成・pushした。feature/day16を保持し、同mainからfeature/day17を作成。この追記でDay 16の記事本文は変更しない。
