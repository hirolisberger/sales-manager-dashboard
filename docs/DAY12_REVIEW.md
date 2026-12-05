# Day 12：商品管理画面の検証・レビュー

確認日2026-11-30（Asia/Tokyo）。基点mainは205452dce4c5b931d56cf08416e60972772a4f28（PR #10）。ユーザーのDay 11記事レビュー完了と、次の記事作成指示を受けてfeature/day12を作成した。

**Day 12は2026-12-02にコマンド・記事のユーザーレビュー承認済み。** 承認対象は2789582。PR #11でmainへマージ済み、day12注釈タグもpush済み。以降は時点ごとの記録で、最新の完了結果は末尾を参照する。

## Day 11からの引継ぎとGit

[PR #10](https://github.com/hirolisberger/sales-manager-dashboard/pull/10)は2026-11-29T17:38:50+09:00にマージ済み。headはc7f985c、mergeは205452d。2026-11-30にローカルmainをff-only同期した。同マージへの注釈付きday11タグも2026-12-02にpush済み。タグの対象205452dをリモートで確認した。

未pushだったDay 11検証ツール修正521cf7dと記録0116e57はPR #10に含まれないため、このfeatureへ5ea633e・98eb325として引き継いだ。原ブランチと元コミットは保持している。修正は開発サーバーとのロック分離・起動待ちと記事の説明で、day11タグには含まれない。共有タグの移動や、承認されていないローカルマージは行わない。この2コミットもDay 12のPR差分に明記する。

## 変更ファイル

| 対象 | 内容 |
| --- | --- |
| apps/web/src/app/products/ | 一覧・登録・編集・利用状態・ページ送り |
| apps/web/src/app/api/products/ | 固定したPOST/PATCHの中継 |
| apps/web/src/components/product-form.tsx | 入力、欄のエラー、処理中の操作禁止、同じ要求の再送、競合 |
| apps/web/src/lib/product-*.ts | 入力、API通信と型確認、サーバー専用参照、中継の境界 |
| api-client.ts / navigation.tsx / page.tsx / globals.css | 接続先検証の共用・導線・共通画面とフォームの表示 |
| apps/web/tests/products.test.ts | 境界・送信条件・応答・中継の単体テスト |
| scripts/verify_day12_web.mjs | 実Chrome・架空API・本番Next.js |
| scripts/verify_day12_live.py | 実Python API・MiniStack・専用テーブル・隔離開発モード |
| [画面仕様](PRODUCT_UI.md)・[手順](DAY12_COMMANDS.md)・[記事](../qiita/day12-product-management-ui.md) | 実装と説明、再現方法、結果と制限 |

Python APIソース・依存と全ロック・API仕様YAML・Compose・infra・Day 0〜10の記事本文は変更していない。Day 11の修正は上記引継ぎ分だけで、完了確認の記録も更新する。私用の進捗・GitHub接続記録・実Auth Tokenはローカルに保持する。

## 単体・回帰・静的確認

| 実行 | 結果と範囲 |
| --- | --- |
| npm --prefix apps/web run test | 131件成功。既存53件＋商品画面関連78件 |
| npm --prefix apps/web run lint | Biome、28ファイル、警告なし |
| npm --prefix apps/web run typecheck | Next.js型生成・tsc成功 |
| npm --prefix apps/web run build | 本番ビルド成功。商品3画面とPOST/PATCH経路を生成 |
| uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q | 337件成功。既存API330件＋引継ぎ修正の7件 |
| uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts | 成功 |
| node --check scripts/verify_day12_web.mjs | 成功 |

Node単体はfetchを差し替えて、整数円の表記・Unicode文字数・未知/null/型違い、一覧条件、ETagの整合、要求キー/If-Match、Origin/Host/Fetch-Site、本文サイズ、エラー本文の非表示と不明な保存結果を確認する。内部ワーカーと公開portが違ってもHostとOriginが一致すれば通り、外部Hostは拒否する回帰を含む。

## 実ブラウザー：架空API15項目

```sh
node scripts/verify_day12_web.mjs
```

本番Next.js・インストール済みChromeの一時プロファイル・架空APIを使い、次を確認した。結果は.cache/day12-web/result.json、画像は同フォルダー。1365pxの編集画面と390pxのフォームを実際に目視し、入力欄と説明の収まりも確認した。

1. 一覧10件、次ページ2件、商品管理の選択表示。
2. 無効商品の空結果を成功として表示。
3. 無効カーソルの案内から条件を保って最初に戻る。
4. 不正コード・空白名称・小数単価の欄別エラー、POSTなし。
5. 連続操作でもPOSTは1回、登録は1件・版1。
6. 名称と単価600への編集・無効化・無効フィルター、コード固定。
7. 同じIDの再有効化、版3。
8. 別操作で版4へ更新してから古い版の保存を拒否。最新取得で反映。
9. コード重複を説明し入力を保持、内部本文を非表示。
10. 保存直後に応答を切断し、同じ要求キー・本文の再送で1件のまま。
11. 一覧503で安全なメッセージと確認ID、内部本文を非表示。
12. 本番Route Handlerが異なるOriginの書き込みを403で拒否。
13. 1365pxと390pxの商品一覧・フォーム、文書全体に横はみ出しなし。
14. 不正IDと存在しないIDで共通404画面。
15. ブラウザーからPythonへの直接通信なし、JavaScript例外なし。

テストではSSRの表示完了と操作可能になるタイミングを分けて待つ。fieldsetのロックは入力要素の単体disabled属性だけでは判断せず、:disabledの実効状態を確認する。

## 実MiniStack：14項目

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day12_live.py
```

実Python APIとMiniStackで、上の共通13項目を再確認した。応答切断・一覧503は架空API限定。画面から変更した名称・価格・状態・版をAPIの保存結果と照合し、二重登録がないことも確認した。

追加の1項目は開発モードでの商品一覧と同一originの登録。専用作業コピーでdevを起動し、登録後のコードと版1をAPIから照合した。元の.env.localや.next/devのロックは使用しない。設定ファイルは書き換えず、作業コピーを削除する。全体結果は.cache/day12-live/result.json（check_count=14）、ブラウザー分はbrowser/result.json（check_count=13）。

ランダム名sales-manager-test-day12-*の新規テーブルと専用ポートだけを使用し、成功・失敗時とも自分のテーブル・API・Next.js・Chromeを後片付けする。既存のMiniStackは稼働していたため停止しない。既存テーブルやボリュームをリセットしない。

## 制限とレビュー項目

- 認証前のlocal/test機能。実AWS・配備・認証後の権限・他ブラウザー・大規模データ・負荷・実AWSの1MiB境界は未検証。
- 再送情報はフォームのメモリーだけ。再読込・別タブ・ブラウザー終了をまたぐ再開は未対応。入力固定の再送中は画面を閉じない案内を表示する。
- 複数ページを読む間の同時更新について同一時点の状態を保証しない。
- 手動確認用のday12-reviewテーブルは自動試験の後片付け対象外。ユーザーのデータを削除しない。
- 原稿リンクのday12タグはPRマージ後に作成する予定。day11タグはpush済みだが、Day 12へ引き継いだ検証修正は含まない。公開前に参照先を確認する。
- レビューでは正常入力、小数の拒否、コード重複、無効化・再有効化、別タブ競合、再送時の案内と記事・手順の再現性を確認してほしい。

提出コミット・push・PRの結果は確定後に追記する。承認前にmainへマージせず、day12タグも作成しない。Day 13は承認・マージ後の開始指示まで進めない。

## 最終確認

共通CSSと接続先検証の変更に対して、Day 11のホーム・接続確認のChrome12項目も再実行して成功した。公開Markdown56本・相対リンク317件・シェル172ブロック、YAML/JSON構文、私用3ファイルのGit除外、現在の公開対象への実トークン・個人情報パターン検査、git diff --checkが成功。履歴全体の再検査を行った結果ではない。既存の認証設定2ファイルは退避時のハッシュ・権限と一致し、依存ロック・Python API・API仕様・Day 0〜10記事はmainとの差分なし。試験の一時作業コピーとChromeプロファイルは削除済み。

## レビュー提出対象と残っているGit操作

実装・記事・検証の対象コミットは2789582953a4b405aa09e8cc56e320e87ec3c869。引継ぎの5ea633e・98eb325もPR差分に含む。この対象ハッシュ・提出状況の記録だけを別コミットにする。

2026-11-30のfeature/day12のpushは、非対話実行でHTTPSのPasswordを読み取れず失敗した。PRは未作成。day11タグも同じ理由で未push。認証を復旧したターミナルでgit push -u origin feature/day12とgit push origin refs/tags/day11を実行し、GitHub側を確認してから、ブラウザーでmain向けPRを作成する。PR本文はローカル.cache/day12-pr-body.mdへ用意する。Day 12は未承認で、mainへの追加マージとday12タグ作成は行っていない。

## 2026-12-02：ユーザーのレビュー承認

ユーザーが「day12はプルリクありますか？ コマンドと記事のレビューは完了です。」と明示したため、Day 12を承認済みにした。承認対象は2789582953a4b405aa09e8cc56e320e87ec3c869。ローカル先端7998ba1との差分はREADMEと本記録の提出状況だけで、アプリ・設定・依存・ロック・記事本文・手順内コマンドは不変であることを確認した。今回も承認・提出の記録だけを更新し、アプリのテストは再実行しない。

GitHub公開APIでmain向けfeature/day12のPRが0件、公開ブランチとday11タグも未反映であることを確認した。ブランチpushを再試行し、ブラウザーでPRを作成する既定の手順へ引き継ぐ。本文は.cache/day12-pr-body.md、タイトルは.cache/day12-pr-title.txtに用意する。承認済みでも未作成PRをマージ済みにはせず、day12タグはPRマージ後のコミットへ作成する。

MiniStack表記の公開前修正はdocs/publication-20261130に別途保持し、今回の承認には含めない。Day 13はmainへのPRマージと別途の開始指示まで着手しない。Qiita公開予定2026-12-12と公開状態は変更しない。

2026-12-02の再試行結果：承認記録63fc45dまでを含むfeature/day12と既存day11タグのatomic pushは、非対話実行でHTTPSの認証入力を読み取れず失敗した。PR・公開ブランチ・day11タグは未反映のまま。承認は取り消さず、認証を利用できるユーザーのターミナルでpushしてから、用意した本文を使ってブラウザーでPRを作成する。これはGitHubでユーザーが使っているパスワードやトークンの誤りを確認したという意味ではない。

## 2026-12-02：ブランチ・タグのpush成功確認

ユーザーのターミナルでの認証再設定・push後、GitHubのfeature/day12がa76064b135b7e6b88dc2d21089d7437c873f195cでローカルと一致することを確認した。origin/feature/day12の追跡も設定済み。day11タグも作成済みで、対象は205452d。GitHub公開APIでmain向けDay 12 PRは0件のため、作成済みとして扱わない。

このpush結果と未反映だった記録の更新だけを別コミットにし、コード・設定・依存・記事本文・手順コマンドは変更しない。PR作成リンクは.cache/day12-pr-url.txt、本文は.cache/day12-pr-body.mdへ用意した。既定どおりユーザーがブラウザーでPRを作成し、承認済みの内容をCreate a merge commitでmainへマージする。day12タグはマージ結果の確認後に作成する。Day 13開始とQiita操作は別途の指示を待つ。

## 2026-12-02：PR #11・day12タグの完了

[PR #11](https://github.com/hirolisberger/sales-manager-dashboard/pull/11)は2026-12-02T22:59:07+09:00にマージ済み。マージコミット23a0e1a77878410ea488a9087e81261c662f3c37と承認済みfeature先端54345c2297ee7878d77559bf387fb190e026720fのツリー一致を確認した。ローカルmainをff-only同期し、同マージへday12注釈タグを作成・pushした。feature/day12は保持。ユーザーの次回開始指示によりfeature/day13を作成した。Day 12のコード・記事本文は変更せず、この完了記録だけをDay 13で補完する。Qiita操作は行っていない。
