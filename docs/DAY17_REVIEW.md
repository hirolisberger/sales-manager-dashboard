# Day 17：CSV出力・S3保存・ダウンロードの検証とレビュー

確認日2026-12-06（Asia/Tokyo）。ユーザーが[PR #15](https://github.com/hirolisberger/sales-manager-dashboard/pull/15)の文書レビュー完了とDay 17開始を明示した。PRは2026-12-06T21:22:32+09:00にマージ済み。735311f3824ba8490f7a0e2e92609a69eb27c22bと提出153a6d2のツリー一致を確認し、mainをff-only同期、同マージへ注釈付きday16タグを作成・pushした。feature/day16を保持し、同mainからfeature/day17を作成。

**Day 17は実装完了・レビュー待ち。** mainマージ・day17タグ・Day 18・Qiita操作は承認前に行わない。独立したdocs/publication-20261130も今回に含めない。

## 実装と変更ファイル

| ファイル | 内容 |
| --- | --- |
| apps/api/src/sales_manager_api/csv_exports.py | 共通選別から上限付きCSV、BOM/CRLF/引用/数式候補の対処 |
| export_models.py / exports.py | 出力情報、最初の応答再送、S3保存後の2項目トランザクション、期限・店舗/操作者境界 |
| export_storage.py / export_bootstrap.py | S3のサイズ/ハッシュ照合、明示的なlocal/test専用バケット初期化 |
| export_routes.py / app.py | POST生成、GET情報、GETダウンロード |
| reports.py / aws.py / settings.py / .env.example | 集計との選別共通化、個人設定から分離したS3、保存先設定 |
| apps/api/tests/test_exports.py / test_export_setup.py / test_aws.py | CSV・障害・再送・境界、バケット初期化、S3のSDK分離 |
| apps/web/src/app/exports/page.tsx / api/exports/route.ts / api/exports/[id]/download/route.ts | 専用画面、同一originの生成・取得 |
| components/export-button.tsx / lib/export-input.ts / export-client.ts / export-proxy.ts | 二重送信抑制・同じキーの再試行・応答と実バイト検証・Blobダウンロード |
| dashboard/page.tsx / navigation.tsx / globals.css | ダッシュボードの条件から出力、導線と390px表示 |
| apps/web/tests/export.test.ts | 66件追加。条件・不正応答・ファイル整合性・同一origin・安全なエラー |
| scripts/verify_day17_exports.py / verify_day17_web.mjs / verify_day17_live.py | 実API/S3、擬似/実接続のChrome、開発モード |
| docs/contracts/openapi.yaml / scripts/verify_day04_contract.py | 同期生成201・completed・相対取得パス・ダウンロード操作、仕様検証 |
| [CSV仕様](CSV_EXPORTS.md) / [コマンド](DAY17_COMMANDS.md) / [記事](../qiita/day17-csv-export-and-s3.md) | 選択理由・再現手順・結果・制限 |

README/AGENTS・計画・全体設計・要件・データ/API仕様・app README・Day 16完了記録も更新。依存・ロック・Compose/infra・Day 0〜16記事本文は変更しない。

.gitignoreの既存exports/除外に対し、Next.jsの3ソースファイルだけを追跡できる例外を追加した。画面/APIルートがGit対象に含まれること、同じディレクトリのCSV/認証ファイルとルートのexports/・私用資料が引き続き除外されることを確認した。

## 検証コマンドと結果

Node.js 24.22.2 / npm 11.19.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33、headless Chromeの隔離プロファイルを使用。

| コマンド | 結果 |
| --- | --- |
| npm --prefix apps/web test | 468件成功（既存402＋追加66） |
| npm --prefix apps/web run lint / typecheck / build | Biome警告なし、ルート型/TypeScript・本番ビルド成功 |
| uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q | 509件成功（既存412＋CSV81＋初期化14＋S3境界2） |
| uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts | 成功 |
| uv run --project infra/local-aws --group contracts --locked python scripts/verify_day04_contract.py | 6グループ成功、16操作とYAML/独立した期待値を確認 |
| uv run --project apps/api --locked python scripts/verify_day17_exports.py | 実Uvicorn/HTTP・MiniStackのDynamoDB/S3で9項目成功 |
| node scripts/verify_day17_web.mjs | 擬似API・本番Chrome19項目成功 |
| uv run --project apps/api --locked python scripts/verify_day17_live.py | 実MiniStack・本番Chrome12項目＋隔離開発モード1項目、計13項目成功 |
| node scripts/verify_day16_web.mjs | 既存ダッシュボードの回帰24項目成功 |
| uv build --project apps/api --out-dir .cache/day17-dist --offline | sdist/wheel作成成功 |

uvは.tools/uv/bin/uvで、UV_CACHE_DIRをプロジェクト内に設定する。結果は.cache/day17-node.log、day17-python.log、day17-types.log、day17-build.log、day17-api-spec.log、day17-exports/result.json、day17-web/result.json、day17-live/result.json。自動検証は開始時に古い成功結果を削除する。

wheelを専用の新しい仮想環境へ導入し、uv.lockから書き出したハッシュ付きのランタイム依存だけを導入した。初回のoffline依存解決ではキャッシュ不足を検出したため、固定ハッシュを照合して取得し、ソース外から新規6モジュールとappを読み込むことに成功した。アプリの依存バージョン・ロックは変更していない。

## 確認した内容

- CSVは取引時の商品名・価格・版、取消除外、訂正後の有効明細。4明細・3売上・数量4・1,430円で集計と一致。
- 紅茶だけは1明細・1件・数量1・330円。無効商品の過去明細・未知商品・空結果・0円・同じSKUの複数行も確認。
- BOM/CRLF/全項目引用、日本語・絵文字・カンマ・引用符・改行、全角/互換文字・空白/不可視文字を含む数式候補と数値の維持を確認。
- 1〜366日、行数・サイズ・Query/売上予算、安全な整数上限、不正な条件・保存データを検証。上限超過ではS3へ途中ファイルを公開しない。
- 同じキーの再送で元の出力情報とファイルを保持し、条件変更で409。競合に負けた試行のファイルだけを削除する。
- S3失敗、確定応答消失後の再読込、成否不明時の未参照オブジェクト保持、既知競合、削除失敗で確定ファイルを壊さない方針を検証。
- 24時間の直前は取得可能、境界で410、再送で期限を延長しない。秒の小数部分は日時として比較する。
- 出力後に売上を訂正しても保存済みCSVは不変。新しいキーの出力だけ最新値となる。APIの再起動後も保存ファイル・出力情報・最初の結果を取得できる。
- 実MiniStackで101売上のページ境界を超えるCSVを照合し、同じサイズで改変したS3ファイルを503で拒否、元へ戻して取得成功。
- 同一origin以外の作成/取得を拒否。任意の保存先・URLを受け入れず、Cookie/Authorization・S3資格情報をブラウザーへ転送しない。
- ブラウザーの二重クリックでPOST1回。応答消失/503後は同じキー・本文で再試行。期限・不正な応答URL・改変ダウンロードで安全なメッセージを表示し、復旧後に取得可能。
- ダッシュボードの期間・商品をそのまま送り、group_byは送らない。表示後の売上変更で指標が異なると注意を表示する。
- Chromeが実ファイルを保存し、バイト列とCSVを解析して照合。1365/390px、画面全体の横はみ出しなし、ブラウザーからPython/S3への直接要求0、JavaScript例外0。
- 実接続の最後は環境ファイルを含まない作業コピーでnext devを起動し、生成POST・ダウンロードGET・1,430円とハッシュを確認する。

## 手順書と後片付け

Day 17レビュー用の専用テーブル・同名バケットを準備し、再実行でprepared=falseと既存データ保持を確認した。バケット単体の初期化も既存データを保持する。

手順書の4シェルブロックを、ポートと.cacheの保存先だけ専用値へ置き換えて実行した。curl4要求、CSVの明細4/売上3/合計1430/数量4・ハッシュ、同じ要求の再送を照合。さらに本番Next.jsの2画面・生成・取得を計4要求で確認した（.cache/day17-command-check-result.json）。既存の8000/3000番は操作しない。

自分で作ったランダム名の一時テーブル・バケット・ファイル、一時API・Next.js・Chromeプロファイル・開発作業コピーを片付けた。day17-reviewと既存MiniStack・手動API・他Dayのデータ・ボリュームは保持する。スクリーンショットとCSVは.cacheだけに保存してGitへ含めない。

## 制限・レビュー項目

- 上限付き同期生成として201を返す。Day 4の202/非同期ジョブ案からの具体化を、コード・YAML・説明で一致させた。
- S3とDynamoDBの原子性はない。成否不明/削除失敗で未参照オブジェクトが残りうる。定期清掃・自動削除/保持期間はDay 24の残課題。
- 画面・CSVや複数Query全体の同一時点性は保証しない。同時更新がない同じデータ時点で合計を照合する。
- 取得期限24時間は自動削除期限ではない。ページ再読込/条件変更をまたぐ要求キーの永続保持は今回の範囲外。
- 現在の操作者はlocal-admin固定。店舗/保存キーの境界検証は実ユーザー認証の検証ではない。実AWS/IAM/バケットポリシー・認証・配備は未検証。
- 負荷・費用、他ブラウザー、Excel/LibreOfficeの実機操作、編集・再保存後の数式解釈、Docker再起動後の今回のCSV固有の保持は未検証。
- 期間/商品切り替え、4明細・3件・数量4・1,430円、再出力と再試行の違い、CSVの内容と記事をレビューしてほしい。

今回の検証で残る失敗はない。mainマージ・タグ作成は承認後。PRは既定どおりユーザーのブラウザー作成へ引き継ぐ。レビュー対象ハッシュ・push・公開候補検査結果は確定後に追記する。

## 公開候補と保全

公開候補230ファイルをGitleaks 8.30.1の標準ルール・除外コメント無効・redact=100で検査し、検出0件。実LocalStackトークンの実値照合、個人パス/メール・鍵のパターン、Git除外を確認した。文書76本・相対422リンク・シェル259ブロック、YAML/JSON構文とgit diff --checkも成功。検査範囲は今回の公開候補で、履歴を書き換えない。検査用コピーは削除した。

認証/環境ファイル4本は開始時のハッシュ・権限と一致し、台帳のみ意図した更新。依存/ロック・Compose/infra・Day 0〜16記事本文を基点mainと照合し不変を確認。全WebソースがGit対象に含まれ、生成CSV/認証ファイルは除外される。一時Day 17テーブル/バケットは0件、レビュー用資源とDay 15データを保持した。1365/390pxの全画面スクリーンショットを目視確認し、取得期限は日本時間で表示する。

## レビュー提出

実装・記事・検証の対象コミットは9f84f6b56ba552a392ca42f68fb42de1c20b1ffd。このハッシュの記録だけを別コミットにする。Gitアーカイブに全230ファイルとNext.jsの3ルートソースを含み、私用資料・認証ファイルを含まないことを確認した。feature/day17をGitHubへpushし、既定どおりユーザーのブラウザーでmain向けPRを作成する。PRは未作成。タイトル・本文・作成リンクは.cache/day17-pr-title.txt、day17-pr-body.md、day17-pr-url.txtに用意する。承認前のmainマージ・day17タグ・Day 18・Qiita操作は行わない。

## 承認・PR・タグの完了記録（2026-12-06）

ユーザーが文書確認・マージ完了とDay 18開始を明示。承認対象9f84f6b、提出8ba7368を[PR #16](https://github.com/hirolisberger/sales-manager-dashboard/pull/16)でmainへマージ済み。GitHub公開APIでマージ日時2026-12-06T22:32:40+09:00、コミットf9c8e7d6f08b84a3056cdcda0008771d1399f431と提出とのツリー一致を確認した。mainをff-only同期し、同マージに注釈付き[day17タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day17)を作成・push済み。feature/day17を保持し、同mainからfeature/day18を作成した。Day 17のコード・記事・測定結果は変更せず、この完了記録だけを追加する。Qiita操作は行っていない。
