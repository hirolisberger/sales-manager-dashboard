# Day 14：売上検索・詳細・訂正・取消の検証・レビュー

確認日2026-12-06（Asia/Tokyo）。ユーザーがPR #12とドキュメントのレビュー完了・Day 14開始を明示した。PR #12はマージ済み、基点mainは1baf7882cce3d7d58eba416404ee94d224b07900。提出70c18c8とマージのツリー一致を確認し、ローカルmainをff-only同期、day13注釈タグを作成・pushした。feature/day13を保持し、feature/day14で作業した。

**Day 14は2026-12-06にレビュー承認・PR #13マージ済み。** day14注釈タグもpush済み。以下は当時の提出記録で、最新の完了結果は末尾を参照する。独立したMiniStack表記修正ブランチは今回に含めない。

## ファイルと範囲

| 対象 | 内容 |
| --- | --- |
| apps/web/src/app/sales/page.tsx | 期間・商品・状態、金額の区別、10件ずつの検索、空/エラー |
| apps/web/src/app/sales/[id]/ | 最新詳細、10件ずつの履歴・変更前後、訂正・取消 |
| apps/web/src/app/api/sales/[id]/ | PATCHと取消POSTの固定中継 |
| components/sale-form.tsx | 登録/訂正の共用、既存明細ID、理由、版競合、成功後の最新GET |
| components/sale-cancel-form.tsx・sale-lines.tsx | 取消の確認/理由と再送、明細表示 |
| lib/sale-record.ts・sale-search.ts・sale-change.ts | 応答整合、検索、理由/訂正入力 |
| lib/sale-management-client.ts・sale-management-api.ts・sale-change-proxy.ts | 固定したAPIの参照・更新、ETag、境界・安全なエラー |
| lib/sale-choices.ts・product-client.ts・sale-catalog.ts | 有効/無効を含む候補取得、上限、失敗時の扱い |
| navigation.tsx・globals.css | 売上検索への導線、状態/フォーム/履歴、スマートフォン表示 |
| tests/sale-management.test.ts | 期間・金額/版/状態・明細・理由・応答と中継の78件 |
| scripts/verify_day14_web.mjs・verify_day14_live.py | Chrome、架空API・実API/MiniStack・隔離開発モード |
| scripts/verify_day13_web.mjs | 登録画面の回帰試験で、親fieldsetのdisabledと50行描画完了を待つ修正 |
| [画面仕様](SALE_MANAGEMENT_UI.md)・[コマンド](DAY14_COMMANDS.md)・[記事](../qiita/day14-sales-management-ui.md) | 説明・再現手順と結果/制限 |

Pythonソースと依存、すべてのロック、API仕様YAML、Compose・infra、Day 0〜13記事本文を変更していない。既存の私用資料・実Auth TokenはGit除外で保持する。共有資料とDay 13確認記録にはPR #12・day13タグの完了を補完する。

## 自動・静的確認

| 実行 | 結果 |
| --- | --- |
| npm --prefix apps/web run test | 324件成功（既存246＋追加78） |
| npm --prefix apps/web run lint | Biome53ファイル、警告なし |
| npm --prefix apps/web run typecheck | Next.js型生成・tsc成功 |
| npm --prefix apps/web run build | 本番ビルド成功。検索・詳細・訂正・取消と変更中継の経路を生成 |
| uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q | 337件成功 |
| uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts | 成功 |
| node --check scripts/verify_day14_web.mjs | 成功 |

単体追加は1/366/367日の期間、年1/年上限・不正日・未来の検索、未知/重複条件、条件とカーソル、最新版/取消版・金額/明細積和・履歴の整合、Unicode理由500文字、無効商品の既存明細と新規行の区別、重複line_id・未知項目、固定URLとヘッダー、版/状態/再送応答の不整合、Origin/Host/JSON/本文サイズ、確定拒否と結果不明を確認する。

## 架空API＋本番Next.js＋Chrome：20項目

```sh
node scripts/verify_day14_web.mjs
```

1. 検索の空結果を成功として表示する。
2. 12件の売上を10件・2件のページで参照する。
3. 検索フォームから商品を指定し、全体1,430円と一致330円を区別する。
4. 保存済み名称と全明細、初回履歴、ナビゲーションの選択1件。
5. 商品無効化後も保存時名称を保って数量/計上日を訂正、理由必須、二重操作でも1要求。
6. 古い訂正のIf-Matchを412で拒否し、最新を読み直す。
7. 明細追加・削除・並べ直し、合計1,210円を保存と照合。
8. 訂正保存後の応答消失。同じキー/本文/If-Matchで再送し、別操作の更新後でも最新GETを表示する。
9. 12版の履歴を10件・2件で参照し、理由と変更前後を表示する。
10. 取消保存後の応答消失。同じ要求を再送して取消履歴は1件だけ。
11. 理由と確認チェックが必要。取消後も1,210円と明細を保持し、変更リンクを除く。
12. 古い取消のIf-Matchを412で拒否し、更新後の売上を取り消さない。
13. 取消済みの訂正フォームを出さず、状態フィルターへ反映する。
14. 検索/履歴の不正カーソルと取得し直し。履歴失敗時も売上本体を表示する。
15. 367日を含む不正な期間を一覧要求前に拒否する。
16. 503から更新で復帰、読取予算超過、不正な詳細応答を安全に表示する。
17. 390pxで検索・詳細・訂正・取消の文書全体にはみ出しなし。
18. 不正ID/存在しないIDで404。
19. 異なるOriginの変更を403で拒否。
20. ブラウザーからPythonへの直接通信・JavaScript例外なし。

出力は.cache/day14-web/result.json。同フォルダーへ画像を出し、モバイルの検索・訂正・取消・詳細を目視でも確認する。検証中は親fieldsetの無効状態も含め、実効的に操作可能になるまで待つ。

## 実Python API＋MiniStack：18項目

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day14_live.py
```

架空API限定の8・10・16を除く共通17項目を、実Python APIと専用MiniStackテーブルで確認した。画面から変えた日付・名称スナップショット・明細ID/順序・版/状態・金額・履歴をGETの保存結果と照合した。

追加の1項目は隔離した開発モードでの同一origin PATCH/取消POST。テスト専用作業コピーでNext.js devを起動し、実APIの版が2つ増え、金額を保持してcancelledになることを確認する。元の.env.localや.next/devロックは使用せず、終了時にコピーを削除する。

ブラウザーの途中出力はcheck_count=17、全体結果.cache/day14-live/result.jsonは18。専用API・Next.js・Chromeとランダムなsales-manager-test-day14-*新規テーブルだけを使い、成功/失敗時とも自分の検証資源だけを片付ける。既存MiniStackは稼働していたため停止せず、既存データ・手動day14-review・ボリュームを保持する。AのAPIはこの自動試験には不要だが、手動のdev/startでは起動が必要。

## 登録フォームの回帰

```sh
node scripts/verify_day13_web.mjs
```

Day 13と共用するフォームの14項目を再確認する。最初の回帰試験では、画面遷移後に親fieldsetがdisabledのまま追加をクリックし、50行になる前に判定して失敗した。スクリプトを実効的な:disabledと描画完了を待つように修正した。アプリ側の入力準備中のロックを緩める変更はしない。修正はDay 14に含み、既存のday13タグは移動しない。

実API試験でも検索結果の読み込み中に行数を判定する競合を検出したため、検証の待機を新しいdocumentと結果の表示に合わせた。成功条件を弱めず、保存結果の一致まで確認する。

## レビュー項目・制限

- [手順書](DAY14_COMMANDS.md)の基本例で1,430円→880円への訂正、取消済みと履歴、商品別一致金額を確認してほしい。
- 訂正と取消の版競合・入力のロック・最新取得、理由と確認チェック、無効商品の既存明細、同じ要求の再送と記事の説明も対象。
- 再送情報はフォームのメモリーのみ。結果不明時は同じ画面で再送し、画面を閉じた後の再開は未対応。
- 実AWS・認証/権限・配備・負荷・他ブラウザー・実AWSのページ境界や応答上限は未検証。商品候補は最大1,000件/11ページ/全体10秒。全ページを同じ時点には固定しない。
- 集計APIとダッシュボードは未実装。取消済みの金額保持と、今後の集計対象からの除外を混同しない。
- day14タグは承認・PRマージ後に作成する予定。公開前に予定リンクを確認する。

既定どおりPR作成・マージはユーザーのブラウザー操作へ引き継ぐ。対象コミットとpush結果は確定後追記する。レビュー承認前なのでDay 15へ進めない。

## 最終確認

登録フォームの修正後の回帰14項目も成功した。最終ソースでNode324件・Biome53ファイル・型検査・Ruff・スクリプト構文が成功。最終ビルドを使ったDay 14の架空API20・実MiniStack18も成功し、390pxの検索・取消の画像で表示の収まりを再確認した。

公開64Markdown・相対リンク357件・シェル208ブロック、YAML/JSON構文、実Auth Tokenとの一致検査、個人情報パターン、私用3ファイルのGit除外、git diff --checkが成功。Gitleaks 8.30.1で公開候補186ファイルを検査し検出0件。検査用コピーは削除した。履歴全体を今回再監査した結果ではない。

既存の接続記録・環境ファイルは退避時のハッシュ/権限と一致。検証専用Day 14テーブル0件、Chromeプロファイル・開発コピー削除、既存MiniStackがrunning/healthyのままであることを確認した。全ロック・Python API・API仕様YAML・Compose/infra・Day 0〜13記事本文は基点mainと差分なし。

## レビュー提出対象

実装・記事・検証の対象コミットは8fd3a166621498a2f69c5c5948b89712a103d40b。対象ハッシュの記録だけを別コミットにする。feature/day14をGitHubへpushし、既定どおりユーザーのブラウザーでmain向けPRを作成する。PRは未作成。タイトル・本文・作成リンクは.cache/day14-pr-title.txt、day14-pr-body.md、day14-pr-url.txtに用意する。承認前のmainマージ・day14タグ・Day 15・Qiita操作は行わない。

## 2026-12-06：レビュー承認・PR #13・day14タグの完了

ユーザーがマージ完了・文書レビュー完了・Day 15開始を明示。承認対象8fd3a166621498a2f69c5c5948b89712a103d40b、提出6a00fe5fba2f9c8dcbeddbf8bc0a1e091661fbbd。[PR #13](https://github.com/hirolisberger/sales-manager-dashboard/pull/13)は2026-12-06T11:26:40+09:00にマージ済み、cf2b094dc4d773bb5f8a4ef4c713aebf5a0ac429。提出とマージのツリー一致を確認し、mainをff-only同期、同マージへday14注釈タグを作成・pushした。feature/day14を保持し、Day 15はそのmainから開始。Day 14のコード・記事本文は変更せず、Qiita操作も行わない。
