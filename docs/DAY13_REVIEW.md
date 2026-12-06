# Day 13：売上登録フォームの検証・レビュー

確認日2026-12-03（Asia/Tokyo）。ユーザーのDay 12完了と次回開始の指示を受け、PR #11のマージを確認した。基点mainは23a0e1a77878410ea488a9087e81261c662f3c37。day12注釈タグを同マージへ作成・pushし、feature/day12を保持してfeature/day13で作業した。

**Day 13は2026-12-06にレビュー承認済み。** PR #12でmainへマージし、day13注釈タグもpush済み。以下は当時の検証・提出記録で、最新の完了結果は末尾を参照する。MiniStack表記修正の別ブランチdocs/publication-20261130は独立して保持し、このDayには混ぜていない。

## 作成・変更したもの

| 対象 | 内容 |
| --- | --- |
| apps/web/src/app/sales/new/ | 商品候補の取得、空結果・取得失敗、売上入力 |
| apps/web/src/app/api/sales/ | 固定POST中継 |
| components/sale-form.tsx | 日付、1〜50明細、整数入力、BigInt合計、登録、再送、完了表示 |
| lib/sale-input.ts | 入力・日付・金額と登録成功応答の整合確認 |
| lib/sale-catalog.ts | 全有効商品、1,000件/11ページ上限、重複・循環の拒否 |
| lib/sale-client.ts・sale-proxy.ts | 固定API通信、応答・エラー・キー・JSON境界 |
| lib/local-write.ts・product-proxy.ts | 商品と売上のOrigin/Host、本文読み込み処理の共用 |
| lib/product-client.ts | 既存の10件一覧を維持し、候補用100件取得を追加 |
| navigation.tsx・page.tsx・globals.css | 売上登録の導線、フォーム、モバイルのナビゲーション |
| tsconfig.json | BigIntリテラルのためtargetをES2020へ変更 |
| tests/sales.test.ts | 入力・金額・日付・応答・中継・候補取得の115件 |
| scripts/verify_day13_web.mjs・verify_day13_live.py | 架空API/実API、Chrome、専用MiniStackテーブル、隔離した開発モード |
| [画面仕様](SALE_UI.md)・[コマンド](DAY13_COMMANDS.md)・[記事](../qiita/day13-sales-registration-form.md) | 実装の説明・再現手順・検証と制限 |

共有資料にDay 12のPR #11・マージ・タグを補完する。Pythonソースと依存、全ロック、API仕様YAML、Compose、infra、Day 0〜12記事本文は変更しない。私用の進捗・接続記録・実Auth TokenはGit除外で保持する。

## 自動・静的確認

| 実行 | 結果 |
| --- | --- |
| npm --prefix apps/web run test | 246件成功（既存131＋追加115） |
| npm --prefix apps/web run lint | Biome37ファイル、警告なし |
| npm --prefix apps/web run typecheck | Next.js型生成・tsc成功 |
| npm --prefix apps/web run build | 本番ビルド成功。/sales/newと/api/salesを生成 |
| uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q | 337件成功 |
| uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts | 成功 |
| node --check scripts/verify_day13_web.mjs | 成功 |

追加テストは、うるう日・JST境界・年0・実在しない日付、整数表記と上下限、0円・重複商品・50明細、9,999,999,999円とその1円超過、JSONの型/未知項目、応答の版/明細順/金額、再送ヘッダー、Origin/Host、本文16KiB、既知拒否と不明な保存結果、候補の1,000件/最終空ページ/循環/重複/無効商品を含む。

target変更前の増分キャッシュがBigIntエラーを保持したため、生成物tsconfig.tsbuildinfoを削除し、同じtypecheckを再実行して成功した。手順書にも対処を記載した。新規依存は導入しない。

## 架空APIと実Chrome：14項目

```sh
node scripts/verify_day13_web.mjs
```

1. 商品0件で商品登録へ案内する。
2. 商品取得503は安全な説明と確認IDを表示し、内部本文を表示しない。
3. 104有効商品を複数ページから取得し、無効商品を除く。ナビゲーションの選択も確認。
4. 未来日・商品未選択・小数単価/数量を欄ごとに拒否し、POSTしない。
5. 明細の追加・削除、標準単価、2明細1,430円の合計、390px画面の収まり。
6. 二重操作でもPOSTは1回。保存は版1・2明細・1,430円で、API参照と一致。
7. 続けて登録すると新しいフォームになる。
8. 50行で追加を止め、削除・追加でも行を取り違えない。
9. 商品無効化後の拒否、入力の保持、明示的な候補更新。
10. PRODUCT_CHANGEDを安全な案内にする。
11. 保存後に応答を切り、同じキー・本文で再送。売上は1件増えるだけで、改名前の保存済み明細を表示。
12. 503後に同じ要求を手動再送し、復帰後に登録成功。
13. 本番中継で異なるOriginを403で拒否。
14. ブラウザーからPythonへ直接通信なし、JavaScript例外なし。

結果は.cache/day13-web/result.json。1365px/390pxのフォーム・完了画像を同フォルダーへ出力する。モバイルの文書全体に横はみ出しがないことを自動確認し、画像でも確認する。

## 実Python API・MiniStack：11項目

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day13_live.py
```

架空API限定の2・10・11・12を除く共通10項目を実APIで確認した。完了画面のIDからGET /sales/{id}を読み、日付、版、明細の商品と数量、合計1,430円を照合する。

追加の1項目は専用作業コピーでの開発モード。/sales/newを表示し、同一originの/api/salesから0円の売上を登録、Python APIの保存結果と版1を照合した。元の.env.localや.next/devロックは使わない。

ブラウザーの出力はcheck_count=10、全体結果.cache/day13-live/result.jsonは11。ランダムなsales-manager-test-day13-*新規テーブル・専用API/Next.js/Chromeを使い、自分のテーブル・サーバー・プロファイル・作業コピーを成功時も失敗時も片付ける。既存MiniStackが起動中だったため停止せず、既存テーブル・ボリュームは変更しない。

## 共通処理の回帰

```sh
node scripts/verify_day12_web.mjs
```

既存商品画面の15項目が成功。登録・更新・無効化・再有効化・版競合・保存後の応答消失と再送・一覧・スマートフォン表示を含み、共通化による回帰を確認した。

## レビュー項目・制限

- [手順書](DAY13_COMMANDS.md)で商品登録→計上日→複数明細→金額→保存結果を確認してほしい。実売単価の変更、0円、小数拒否、50行、無効商品の扱い、記事との一致も対象。
- 要求キー・本文はフォームのメモリーだけ。画面を閉じた後の再送再開は未対応。結果不明時に再読込せず、同じ画面で再送する案内を確認してほしい。
- 商品候補は1,000件/11ページ/全体10秒までで、全ページの同一時点性は保証しない。画面から商品版を送る方式ではない。
- 成功時の表示は登録時点の記録。後日の訂正・取消後の最新結果は別の詳細参照で扱う。
- 実AWS・認証/権限・配備・負荷・他ブラウザー・実AWSの1MiB境界は未検証。売上検索・詳細・訂正の画面は今回未実装。
- 手動day13-reviewテーブルは自動試験の後片付け対象外。全体リセットやボリューム削除はしない。
- day13タグはレビュー承認・PRマージ後に作成する。記事の予定リンクはまだ公開先確認済みとしない。

実装と記事に既知の検証失敗は残っていない。レビュー承認前なのでDay 14へは進めない。レビュー対象コミット・push・PR提出状況は確定後に追記する。既定どおりPR作成・マージはユーザーのブラウザー操作へ引き継ぐ。

## 最終確認

公開対象60Markdown・相対リンク336件・シェル190ブロック、YAML/JSON構文、実Auth Tokenの一致検査、個人情報パターン検査、私用3ファイルのGit除外、git diff --checkが成功。Gitleaks 8.30.1で今回の公開候補164ファイルを検査し、検出0件。検査用コピーは削除した。履歴全体を再監査した結果ではない。

最終ビルドで架空API14・実MiniStack11を再確認した。最終の390pxフォーム画像でナビゲーションと入力欄の収まりを確認。検証用テーブル0件、Chromeプロファイルと開発コピーの削除を確認した。既存の認証設定と接続記録は退避時のハッシュ・権限と一致し、実値は表示・転載しない。

## 提出対象

実装・記事・検証の対象コミットは8a1bd0ea7dd12b03d80337beae9c103df13103f0。このハッシュを記録する変更だけを別コミットにする。feature/day13をGitHubへpushしてブラウザーでmain向けPRを作成する。PRはまだ未作成。本文・タイトル・作成リンクはローカル.cache/day13-pr-body.md、day13-pr-title.txt、day13-pr-url.txtへ用意する。レビュー承認前にmainへマージせず、day13タグを作らない。

## 2026-12-06：レビュー承認・PR #12・day13タグの完了

ユーザーがPRと文書のレビュー完了・Day 14開始を明示した。承認対象8a1bd0ea7dd12b03d80337beae9c103df13103f0、提出先端70c18c85dfbf70ef9d834c7fdbe995fab54ee9a6。[PR #12](https://github.com/hirolisberger/sales-manager-dashboard/pull/12)は2026-12-06T01:28:54+09:00にマージ済み、1baf7882cce3d7d58eba416404ee94d224b07900。提出とマージのツリー一致を確認、ローカルmainをff-only同期し、同マージへday13注釈タグを作成・pushした。feature/day13は保持する。Day 14の共用フォーム回帰で検証スクリプトの待機を修正し、その変更はDay 14に含める。day13タグは移動せず、Day 13記事本文も変更しない。Qiita操作なし。
