# Day 18：CSV取り込み・行検証・重複防止の検証とレビュー

2026-12-07検証。開発は実装完了、レビュー待ち。公開予定は2026-12-18 JSTで、公開状況とは分けて管理する。Qiita操作は行っていない。

基点はDay 17の[PR #16](https://github.com/hirolisberger/sales-manager-dashboard/pull/16)マージf9c8e7d6f08b84a3056cdcda0008771d1399f431。同mainからfeature/day18を作成した。[day17タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day17)は同マージへ作成・push済み。feature/day17を保持し、独立したdocs/publication-20261130は今回に含めていない。

## 成果物と確認する順番

1. [記事](../qiita/day18-csv-import-validation-and-duplicates.md)：説明、上限、結果、対象外を確認する。
2. [コマンド解説](DAY18_COMMANDS.md)：A/B/Cを分け、MiniStack・API・画面を起動して操作する。
3. [仕様](CSV_IMPORTS.md)：専用5列、事前検証、全新規分の一括保存、二段階の重複防止を確認する。
4. [API仕様書](contracts/openapi.yaml)：取り込み2操作を追加し、全18操作へ更新した。
5. [架空テンプレート](../apps/web/public/sales-import-template.csv)：SAMPLE-001が1,430円、SAMPLE-002が550円、全体1,980円・数量4。

APIのcsv_imports.pyは保存しない全行検証、imports.pyは保存計画・応答再送、import_routes.pyはJSONサイズ・形式とHTTP処理。sale_creation.pyへ通常登録と共通のスナップショット/履歴生成を切り出した。売上APIの既存の金額・再送ルールは回帰テストで確認した。

Next.jsは/imports、import-form.tsx、入出力検証・APIクライアント・同一originのRoute Handlerを追加した。既存のCSV出力画面は取り込み案内の一文だけ更新した。依存関係とロック、Compose/infra、Day 0〜17の記事本文は変更していない。Day 17確認記録はPR/タグ完了情報のみ追記した。

## 実行した確認

| 確認 | コマンド・結果 |
| --- | --- |
| Python回帰・追加検証 | uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q：558件成功（取り込み49件追加） |
| Python静的検証 | uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts：成功 |
| API仕様 | uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py：6グループ成功、18操作・operationId・更新/登録ヘッダー・既存仕様を確認。2026-12-13に依存グループ指定を修正し再検証 |
| Node.js | npm --prefix apps/web test：502件成功（取り込み34件追加） |
| Web静的・型・ビルド | npm --prefix apps/web run lint / typecheck / build：すべて成功 |
| 実API/MiniStack | python scripts/verify_day18_imports.py：9項目成功 |
| 模擬API・本番Chrome | node scripts/verify_day18_web.mjs：13項目成功 |
| 実API・本番Chrome/隔離dev | python scripts/verify_day18_live.py：本番10項目＋隔離dev1項目成功 |
| 手順書の実行 | 手順7の2シェルブロックを専用APIで実行。事前検証、201の保存と同じcurlの再送を確認（HTTP3要求） |
| 配布物 | uv buildでsdist/wheel作成。実行時依存のみをハッシュ付きrequirementsから別仮想環境へ導入し、ソース外のwheelから新モジュールと18操作を読込成功 |

ここでのuvは.tools/uv/bin/uv。ブラウザー/実SDK試験は[手順9](DAY18_COMMANDS.md)の順序でbuild後に実行する。模擬試験と実試験の結果は混ぜず、.cache/day18-web/result.json、day18-live/result.json、day18-imports/result.jsonへ記録した。詳細ログや画像はローカル検証資料で公開対象にしない。

### 追加した単体テストの内容

- UTF-8、BOM、改行、ヘッダー/列数/引用符、空ファイル、空行、サイズ・行・売上数上限。
- ID・商品コード、日付/JST未来日、整数・負数・小数・全角・先頭ゼロ・単価/数量/合計の境界。
- 行/列エラー、先頭50件と打切り、入力本文や内部メッセージの非転載。
- 未登録/無効商品、商品名・価格・版・状態が変わった場合の再検証と保存直前の競合。
- 検証で書込なし、複数売上・スナップショット・履歴・日付コピー・ID対応表・応答記録の同時保存。
- 同じ要求キーの元の結果、同じキーの本文変更拒否、先行成功、保存後の応答消失と保存前の失敗。
- 別キー/BOM/改行変更での重複スキップ、同IDの内容不一致、既存/新規混在、訂正・取消後の非復活。
- 店舗ごとの外部ID/要求結果の分離、壊れた保存済み対応表の安全な503。
- 最大20商品・5売上の41操作、JSON転送400KiB、重複JSONキー、未知URL条件、awsモードSDK生成前拒否。
- Next.jsの入出力の形・件数/金額の整合性、API接続先固定、no-store、redirect拒否、origin・キー・サイズ・失敗時のuncertain。

### 実接続とブラウザーの内容

実APIは独立した一時テーブルで、読取だけの検証、不正行の保存0件、2売上・3明細・1,980円、履歴と集計、API再起動後の元の結果、外部ID重複、取消・無効商品、商品変更後の409、最大41操作を確認した。

ブラウザーは専用Next.js本番サーバーと隔離Chromeプロファイルを使用した。ファイル選択・UTF-8/サイズ・行エラー・確認前は未登録・商品変更後の再検証・二重クリック1回・売上リンク・同じファイルの新規0件・同一origin制限・1365/390pxを確認した。通信消失・503・壊れた応答の同じキー/本文再試行は模擬APIで確認。実APIでは正常操作10項目と隔離devの検証→保存→再送を確認した。390pxと1365pxの全画面画像を目視確認し、モバイルの表を横スクロールにした。

検証専用API/Next.js/Chrome・プロファイル・dev作業コピー・一時テーブルを片付けた。ユーザーの既存MiniStackと確認用データは保持。sales-manager-test-day18-reviewには初回準備で架空商品COFFEE/TEAの2件のみを登録し、SAMPLE-001/002は未使用のまま保持した。

## レビューで確認してほしい項目と残課題

- Day 17の出力とは別の5列テンプレートでよいか。
- 64KiB・20明細・5売上の上限と、入力エラー時に全新規分を保存しない方針。
- 新規分の金額/数量、登録済み分の表示と詳細リンク、同じCSVで二重登録されないこと。
- 同じIDでの内容変更は訂正ではなくエラーで、訂正・取消は既存画面を使うこと。
- PREVIEW_CHANGEDの再検証と、結果不明時の同じ要求での再試行の違い。
- 記事、A/B/Cの確認手順と期待値が操作結果に合うこと。

実AWS/IAM・認証/権限・配備、負荷/費用、大量/非同期CSV、Shift_JIS、Excel/LibreOfficeの実機での編集・再保存、他ブラウザー、複数時点をまたぐ集計のスナップショット保証は未検証・対象外。Mermaidの図は手順を照合したがレンダラー表示は未確認。現在のlocal-admin・loopback制限は認証の代替ではなく、認証はDay 19以降。入力CSVはS3やディスクへ保存せず、取込一覧APIも設けない。

今回の検証に残る失敗はない。PRは既定どおりユーザーのブラウザー作成に引き継ぐ。レビュー承認前にmainマージ・day18タグ作成を行わない。Day 19へはまだ進めない。

## 公開候補と提出記録

公開候補252ファイルをGitleaks 8.30.1の標準ルール・除外コメント無効・redact=100で検査し、検出0件。実LocalStackトークンの実値照合、個人パス・メール・鍵のパターン、Git除外を確認した。文書80本・相対451リンク・シェル275ブロック、YAML/JSON構文とgit diff --checkが成功。検査は今回の公開候補を対象とし、過去履歴は書き換えない。検査用コピーは削除した。

既存の私用運用資料・認証/環境ファイルは台帳を除き開始時のハッシュと権限に一致。全Webソースと架空テンプレートがGit対象で、認証ファイル・個人用運用資料・生成CSVは対象外。依存・ロック・Compose/infra・Day 0〜17記事本文が基点mainと不変であることを確認。一時Day 18テーブルは0件で、reviewテーブルのSAMPLE-IDは未使用、Day 15/17の確認用データを保持した。

実装・記事・検証のレビュー対象は4ff71543eb9254e1959db1eb90cd62c50c89ba1c。この対象ハッシュの記録だけを別コミットにする。Gitアーカイブ252ファイルに全Webルート・架空テンプレートを含み、私用資料・認証ファイルを含まないことを確認した。feature/day18をGitHubへpushし、既定どおりユーザーのブラウザーでmain向けPRを作成する。PRは未作成。タイトル・本文・作成リンクは.cache/day18-pr-title.txt、day18-pr-body.md、day18-pr-url.txtへ用意する。承認前にmainへマージせず、day18タグ・Day 19・Qiita操作は行わない。

## 2026-12-13：API仕様検証の依存グループ指定を修正

ユーザーのNo module named 'yaml'を、手順書にあったAPI仕様検証コマンドで再現した。PyYAML・jsonschema・openapi-spec-validatorはinfra/local-awsのcontractsグループに定義済みだが、Day 18の同期・実行コマンドに--group contractsがなかった。前回の成功記録では、必要なパッケージがない環境での手順の再現性を確認できていなかった。

DAY18_COMMANDS.mdの同期・検証コマンド、この記事に対応するQiita原稿、上の検証表を修正した。新規の隔離仮想環境でも、--locked --group contractsによる同期と検証で6グループの成功を確認した。依存定義・ロックファイル、アプリケーションコード、MiniStack・保存データは変更していない。追加のアプリ動作試験は行わず、今回変えたコマンドと文書を検証対象にした。修正後もDay 18はレビュー待ちで、承認・次のDay開始・Qiita操作は行わない。

## 承認・PR・タグの完了記録（2026-12-13）

ユーザーがPRと文書レビュー完了、Day 19開始を明示。最新対象f0aa247を[PR #17](https://github.com/hirolisberger/sales-manager-dashboard/pull/17)でmainへマージ済み。GitHub公開APIでマージ日時2026-12-13T14:43:46+09:00、47f760aebe079d1589b5e64e06401dab699bad88と提出とのツリー一致を確認した。mainをff-only同期し、同マージに注釈付き[day18タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day18)を作成・push済み。feature/day18を保持し、同mainからfeature/day19を作成。承認済みのコード・記事本文は変更せず、この完了記録だけを追加する。Qiita操作なし。
