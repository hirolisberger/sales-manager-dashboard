# Day 20：結合・画面E2Eテストの検証とレビュー

実装開始2026-12-13、最終確認2026-12-14（Asia/Tokyo）。feature/day20で実装・記事を作成。Day 19はユーザーのレビュー完了と[PR #18](https://github.com/hirolisberger/sales-manager-dashboard/pull/18)のマージを確認し、同main 5ab9ecfc99e72a7a3aaecd3ff1b25da4f10e25f4から開始した。day19タグを同マージへpush済み。

## 今回の成果物

- [TESTING.md](TESTING.md)：固定データ、HTTP8項目、画面4シナリオ、境界と後片付け。
- [DAY20_COMMANDS.md](DAY20_COMMANDS.md)：ターミナルCでの準備・実行・結果確認と各コマンドの意味。
- [verify_day20_e2e.py](../scripts/verify_day20_e2e.py)：専用資源/API/Webの起動・本番ビルド・結果保存・終了処理。
- [day20_workflow.py](../scripts/day20_workflow.py)：認証・商品・売上・集計・CSVをHTTPでつなぐ確認。
- [test_day20_e2e.py](../scripts/test_day20_e2e.py)：環境分離、マスク、失敗時の資源/子プロセス終了の9テスト。
- [Playwright設定](../apps/web/playwright.config.ts)、[画面操作](../apps/web/e2e/sales-workflow.spec.ts)、[レポーター](../apps/web/e2e/reporter.ts)。開発依存Playwright Test 1.66.0とロック、Biome対象を更新。
- [AWS_PREPARATION.md](AWS_PREPARATION.md)：ユーザーから依頼されたAWS準備の時期・MFA・予算・一時認証。実AWS操作は未実施。
- [Qiita記事](../qiita/day20-integration-and-e2e-tests.md)：公開予定2026-12-20 JST。[成功結果例](examples/day20-verification.json)も保存。

アプリの業務処理、API仕様、認証方式、Compose/infraと既存記事本文を変更するDayではない。CIはDay 21、IaC/AWS対応はDay 22以降に残す。

## 実行結果

確認環境はmacOS arm64、Node.js 24.22.2 / npm 11.19.1、Next.js 16.4.6 / React 19.3.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33、インストール済みGoogle Chrome。Playwright Test 1.66.0をpackage-lock.jsonで固定。公式資料とNext.js同梱ガイドを確認した。

| 検証 | コマンド・結果 |
| --- | --- |
| Python | `uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py scripts/test_day20_e2e.py -q`：626件成功 |
| Node.js | `npm --prefix apps/web test`：524件成功 |
| Ruff | `uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts`成功。新規Python3本のformat確認も成功 |
| Web静的確認 | `npm --prefix apps/web run lint`：89ファイル成功。`npm --prefix apps/web run typecheck`成功 |
| API仕様 | infra/local-awsの`--locked --group contracts`でverify_day04_contract.pyを実行し、20操作を含む6グループ成功 |
| 実接続と実画面 | `uv run --project apps/api --locked python scripts/verify_day20_e2e.py`：HTTP8項目・E2E4件、独立した本番build/start成功。再試行0回 |
| ロックからの再導入 | 一時ディレクトリでnpm ci成功。Playwright関連3パッケージ1.66.0とロック不変を確認、npm監査の検出0件。手元のnode_modulesは置き換えていない |

上のuvはプロジェクト内`.tools/uv/bin/uv`。コピーして実行する場合は[コマンド解説](DAY20_COMMANDS.md)を使う。必要なMiniStackと一時API/Next.jsを使う実接続テストは、pytestの単体テストとは別に実行した。

### 金額と状態

登録2,640円→訂正2,090円→取消1,430円を確認。古い版は412、取消済みの再取消は409。履歴の操作者はCognitoの認証ユーザーで、日別・月別・商品フィルター、limit=1の全件取得、前後の月境界、別月への計上日訂正も確認した。商品名・単価変更/無効化後も保存値を保持し、不正な混在要求で有効売上が増えない。

CSVはS3から実際に取得し、BOM/CRLF、バイト数、SHA-256、3明細・数量3・合計1,430円を検証。画面のダウンロードも出力メタデータと一致した。CSV取込660円を加えると2,090円、同じ外部IDの再取込は追加0円だった。

### ブラウザー

1365px/390pxの各幅で、業務フローと不正入力/セッションの2種類、計4シナリオが成功。商品・売上・訂正・取消・集計・CSVは実フォームを操作し、二重クリック時のPOST1回、ログアウト後の保護、Cookie消失後のログイン誘導と業務メニュー不在、小数入力時のPOST不送信、JavaScript例外なし、ブラウザーがNext.js以外へHTTP通信しないことも確認。390pxはビューポートで、スマートフォン実機ではない。

### テスト補助処理

9件で、実資格情報や別endpoint/store等の子プロセスへの継承防止、パスワード/JWT/Cookieのマスク、成功・失敗時の削除、1資源の削除失敗時も他資源を削除すること、既存テーブルを削除しないこと、プール作成失敗時の残資源削除、正常終了/タイムアウト時の専用プロセスグループの終了を確認した。

実行時の資格情報JSONは600、一時ディレクトリは700。trace/動画/スクリーンショット/storageStateを保存しない。失敗時DOMなどの一時記録も作業コピーと一緒に削除し、最終JSONには固定の項目名・結果だけを含める。

## レビューで確認すること

1. 手順5の1コマンドで、手動のA/Bなしに実行できること。MiniStackだけは必要。
2. statusがpassed、HTTP8項目、ブラウザー4件となり、cleanupに5項目が並ぶこと。
3. 固定した金額と記事の説明が一致すること。テストデータが手動のレビュー用画面へ残らないのは意図した動作。
4. APIだけの確認とE2Eを区別し、PC幅/390pxや実AWS未検証の制限が説明されていること。
5. AWS準備ガイドの時期と、現在は実リソースの手動作成が不要という説明が分かること。

## 未検証・残課題

実AWS/IAM/配備、Firefox/WebKit、他OS、負荷、長時間セッション、CIは未検証。現在のlocal/test専用APIと、メモリ内セッション/HTTP CookieをAWSへそのまま公開配備することはできない。予算通知は費用上限の保証ではなく、配備の権限・見積もり・撤去方法はDay 22で提示する。

実装中の失敗は、無効商品の保存済み明細IDを省いたテスト入力と、Python APIの201をNext.js BFFにも期待したアサーションだった。元の仕様に合わせてテストを修正し、最終版の実接続・画面試験は成功した。Ruffは必要なAPI設定を明示して確認した。

Day 20はレビュー待ち。承認前にmainマージ・day20タグ・Day 21・Qiita操作へ進まない。公開前のファイル確認・レビュー対象コミット・提出結果は末尾へ追記する。

## 公開候補と既存データの確認

公開候補286ファイルをGitleaks 8.30.1の標準ルール、除外コメント無効・redact=100で検査し、検出0件。実LocalStackトークンと手元のレビュー用4パスワードの実値照合、個人パス/メール・秘密鍵などのパターン、私用資料・認証ファイルのGit除外を確認した。検査は今回の公開候補を対象とし、全履歴の安全性を保証するものではない。

公開Markdown89本・相対リンク501件・シェル304ブロック、YAML/JSON構文、git diff --checkが成功。APIソース/既存テスト・API仕様・infra/Compose・Day 0〜19の記事本文は不変。全WebソースのGit対象を確認。私用資料・envは台帳の意図した更新を除き開始時のハッシュと権限を保持した。

最終試験のcleanupは、専用サーバー終了、プール削除、S3オブジェクト/バケット削除、テーブル削除、一時資格情報/ビルド/ブラウザー記録削除の5項目が成功。既存MiniStackと手動レビュー用データを維持する。今回のテストに残る失敗はない。

## レビュー提出

実装・記事・検証のレビュー対象は55960820c643d342c5fe014c0f3da67433d4319f。以後は対象ハッシュと提出の記録だけを別コミットにする。Gitアーカイブ286ファイルに新しいテスト・設定・記事・結果例を含み、私用資料やenv・生成した資格情報を含まないことを確認した。提出ブランチはfeature/day20。PRは従来どおりユーザーがブラウザーでmain向けに作成する。作成画面はhttps://github.com/hirolisberger/sales-manager-dashboard/compare/main...feature/day20?expand=1、タイトルと本文はローカルの.cache/day20-pr-title.txtと.cache/day20-pr-body.mdへ用意した。現時点でPRは未作成。レビュー承認前にmainマージ・day20タグ・次のDay・Qiita操作へ進まない。

## 2026-12-16：レビュー承認・PRマージ・タグ

ユーザーがDay 20のドキュメントレビューとPRマージ完了を明示し、Day 21開始を指示した。[PR #19](https://github.com/hirolisberger/sales-manager-dashboard/pull/19)は2026-12-16T20:54:19+09:00にマージ済み。マージe9777d03db7b3913bf2143787ed35a1d73e372fcは提出5d2b2567b72f98857192b3b44e2d2714f092a158とツリーが一致する。承認対象は55960820c643d342c5fe014c0f3da67433d4319f。ローカルmainをff-only同期し、同マージに注釈付き[day20タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day20)を作成・pushした。feature/day20を保持。ここでは完了記録だけを補完し、実装と記事本文は変更しない。Qiita操作は未実施。
