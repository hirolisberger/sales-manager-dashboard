# 【Day 14】売上一覧・詳細・訂正・取消の画面を作る：検索から変更履歴まで

シリーズ：**Next.js・Python・AWSで作る売上管理システム**

公開予定：2026年12月14日（日本時間）。開発・レビューとQiitaへの公開は別に管理します。

## はじめに

[Day 13の売上登録フォーム](https://github.com/hirolisberger/sales-manager-dashboard/blob/day13/qiita/day13-sales-registration-form.md)で登録した売上を、画面から探し、詳細を見て、必要なら訂正・取消できるようにします。

今回は[Day 9の検索API](https://github.com/hirolisberger/sales-manager-dashboard/blob/day09/docs/SALE_QUERIES.md)と[Day 10の訂正・取消API](https://github.com/hirolisberger/sales-manager-dashboard/blob/day10/docs/SALE_CHANGES.md)を利用し、Pythonの保存処理やAPI仕様は変更していません。ローカルAWS環境はMiniStackです。

## この記事の到達点と前提

- 過去の期間・商品・状態で売上を探し、ページを進められる
- 保存時の商品名と全明細、最新版・変更履歴を確認できる
- 理由を残して訂正・取消し、古い画面からの上書きを防ぐ
- 保存結果が不明な場合は同じ要求で再送し、完了後に最新版を読み直す

使用版はNode.js 24.22.2、Next.js 16.4.6、React 19.3.1、TypeScript 6.0.3、Python 3.14.9、MiniStack 1.5.33。2026年12月6日にmacOS ARM64で確認しました。依存・ロックは変更していません。

完成版は[day14タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day14)で共有する予定です。レビュー承認・PRマージ後に作成するため、現時点では未作成です。詳しい[画面仕様](https://github.com/hirolisberger/sales-manager-dashboard/blob/day14/docs/SALE_MANAGEMENT_UI.md)、[コマンド解説](https://github.com/hirolisberger/sales-manager-dashboard/blob/day14/docs/DAY14_COMMANDS.md)、[検証記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day14/docs/DAY14_REVIEW.md)もそのタグへ含める予定で、Qiita公開前に参照先を確認します。

## 1. 検索条件をURLで表す

/salesに、開始日・終了日・商品・売上状態を指定する検索フォームを追加しました。初期期間は日本時間の当月1日から本日です。

```text
/sales?start_date=2026-01-01&end_date=2026-01-31&status=all
```

開始・終了日を含む366日以内を指定できます。実在しない日、逆順、同じ条件の重複、未知の条件はエラーにします。検索は未来の日付も指定可能で、登録時の「本日以前」という条件とは分けています。

Server ComponentでsearchParamsを読み、Python APIに条件を渡します。採用版ではparams・searchParamsをPromiseとして扱うため、同梱ドキュメントと公式資料を確認してから実装しました。[Next.jsのpage資料](https://nextjs.org/docs/app/api-reference/file-conventions/page)

フォームから再検索するときはカーソルを送らず、最初のページから取得します。次ページリンクは期間・商品・状態を保ち、応答のnext_cursorだけを追加します。

## 2. 売上全体と、条件に一致した明細を分ける

コーヒー550円×2、紅茶330円×1の売上を、紅茶で絞る例です。

| 表示 | 金額・数量 |
| --- | --- |
| 売上全体 | 1,430円 |
| 条件に一致する明細 | 330円・数量1 |

売上全体の1,430円を「紅茶の売上」と表示しないよう、APIのtotal_amount_yenとmatched_amount_yenを別の列にしました。

状態も「すべて」「有効な売上」「取消済み」から選べます。取消済みの記録は金額を保持して表示します。この一覧自体は集計機能ではなく、集計APIはDay 15で作る予定です。

商品候補は無効商品も含めて取得します。過去の売上を、現在販売していない商品で探せるためです。候補には最大1,000件・11ページ・全体10秒の上限を設け、候補取得に失敗しても期間と状態の検索は使えるようにしています。詳細の「この商品で検索」からは、過去の明細の商品IDも引き継げます。

## 3. 次ページと空結果・失敗を区別する

一覧は計上日降順、同じ日の中は売上UUID降順、1ページ10件です。登録した順ではありません。

カーソルがあるページでも、条件に一致する売上がなく空結果になる場合があります。itemsが空でもnext_cursorがあれば次へ進めるようにしました。

| 状況 | 画面の扱い |
| --- | --- |
| 検索成功・0件 | 該当なしの案内 |
| カーソル無効・期限切れ | 条件を維持して最初から取得するリンク |
| 読取予算超過 | 期間を小さくする案内 |
| 通信失敗・不正応答 | 安全な取得失敗の説明と確認ID |

ページ間の同時更新について、全ページが同じデータ時点になる保証はありません。再検索で結果が変わることはあり得ます。

## 4. 詳細と変更前後を表示する

/sales/{id}では、現在の版・状態・計上日・全明細・合計を表示します。商品名やコードは売上へ保存した値を使い、現在の商品マスタを改名しても過去の表示を差し替えません。

履歴は版の昇順、10件ずつです。理由、操作者、UTCの操作時刻、変更前後の計上日と金額を表示し、明細は開閉できるようにしました。履歴のカーソルが無効でも、売上本体の表示は残します。

現在の操作者はローカル開発用の固定値です。誰が操作したかを本人認証した結果ではなく、認証はDay 19の予定です。

## 5. 訂正では全明細とline_idを送る

訂正画面はDay 13のフォームを共用し、保存済みの計上日・単価・数量を初期値にします。現在の標準単価で過去の実売単価を上書きしません。

訂正APIは、変更した数量だけを送る方式ではありません。訂正後の全明細と理由を送ります。

```text
既存の行：line_idを保持して送る
削除した行：送らない
新しい行：line_idを省略する
明細順：送った配列順
```

同じline_id・商品を保持する行は、取引時の商品名・コードをそのまま使います。商品が現在無効でも、既存明細の数量・実売単価は訂正できます。新しい明細や商品変更には現在有効な商品を使います。

理由は空白だけでない1〜500文字。小数の拒否、1〜50明細、合計上限、BigIntによる金額プレビューは登録フォームと共通です。保存する金額は引き続きPython APIが再計算します。

## 6. 版の競合を上書きしない

詳細取得で受け取ったETagをIf-Matchに入れて訂正・取消を送ります。

```http
If-Match: "v2"
Idempotency-Key: 00000000-0000-4000-8000-000000000014
```

これは形式の例です。実際には取得したETagと、操作ごとに発行したUUIDを使います。

If-Matchは取得後の変更を上書きしないための条件です。条件が一致しない場合は412になります。[MDNのIf-Match資料](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/If-Match)

画面では412を受けたら保存を止め、「最新の売上を読み直す」を表示します。古い入力を自動的に再適用せず、未保存の入力をクリアして見直します。取消画面を開いた後、別の操作で訂正された場合も、古い画面から勝手に取り消しません。

## 7. 取消は理由と確認を必須にする

取消画面では対象の明細と金額を表示し、取消理由と確認チェックを入力してから保存します。

取消は売上を削除する操作ではありません。明細と金額を残したままcancelledへ変え、版と履歴を増やします。取消後は復活・再訂正できないため、詳細の訂正・取消リンクを除き、直接URLを開いてもフォームを出しません。

画面だけの制御で安全性を保証するものではなく、状態・版の最終判定は既存のPython APIでも行います。

## 8. 再送応答を「現在の売上」として使わない

訂正・取消もUUIDの要求キーと本文、If-Matchをセットで保持します。送信中は入力と連続操作を止めます。切断・タイムアウト・5xxなどで保存結果が不明なら、同じキー・本文・If-Matchで手動再送します。

重要なのは、再送で返される成功応答が最初の保存時点の記録であることです。

```text
版4を取得
  → 訂正が成功して版5になるが、応答だけ消失
  → 別の訂正で版6になる
  → 最初の要求を再送すると版5の成功応答
  → 画面は詳細へ移動し、GETで現在の版6を取得
```

この流れを架空APIのブラウザー試験で確認しました。成功応答をそのまま最新詳細として表示せず、必ず参照し直します。取消も同じ要求の再送で履歴が重複しないことを確認します。

要求情報は同じフォームのメモリーだけに保持します。タブを閉じた後の再開は未対応です。結果不明の間は再読込せず、同じ画面から再送する案内を付けています。

## 9. ローカルで確認する

すべてsales-manager-dashboard/から実行します。Day 13までの導入済み環境を前提とし、新規導入とコマンドごとの説明は前述の手順書にまとめています。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
docker compose --env-file /dev/null -f compose.yaml up -d --wait
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day14-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-data --env-file apps/api/.env.example init
```

ターミナルAでAPIを起動し、手動確認中はそのまま動かします。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day14-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

ターミナルBも同じルートと環境で画面を起動します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

/salesを開きます。新しい手動確認用テーブルなら商品・売上を登録してから検索します。計上日2026-01-01、コーヒー550円×2・紅茶330円×1の1,430円を登録し、コーヒーを1個へ訂正すると880円です。取消後も880円は記録に残り、取消済みで検索できます。

MiniStackはDockerでバックグラウンド動作するので、起動済みなら毎回コマンドを実行する必要はありません。実際に停止していると商品・売上を読む処理は動きません。

## 10. 検証した結果

Bのdev/startをCtrl+Cで停止してから、テストとビルドを実行します。

```sh
npm --prefix apps/web run test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
npm --prefix apps/web run build
node scripts/verify_day14_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day14_live.py
```

| 検証 | 結果 |
| --- | --- |
| Node標準テスト | 324件成功（既存246＋追加78） |
| Biome・型検査・本番ビルド・Ruff | 成功 |
| 架空API・本番Next.js・Chrome | 20項目成功 |
| 実Python API・MiniStack | ブラウザー17＋隔離した開発モード1、計18項目成功 |
| 既存Pythonの回帰 | 337件成功 |
| 既存の登録画面の回帰 | 14項目成功 |

実MiniStackでは保存した明細・日付・金額・版・状態・履歴をAPIから照合しました。開発モードでも同一originの訂正・取消を確認しています。保存後の応答消失、503・不正応答は架空APIで再現し、実環境の障害試験を完了したとは扱いません。

これらの自動試験は専用ポート・一時テーブル・Chromeを使います。手動確認用のAは不要で、実API試験では検証スクリプト自身がAPIを起動・停止します。MiniStackは起動が必要です。架空API試験はMiniStackも不要です。試験終了時には自分の検証資源だけを削除し、既存データとボリュームを保持しました。

本番モードの手動確認は、ビルド後にBで次を実行します。このときはAのAPIとMiniStackが必要です。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

startはビルド済み画面を手元で動かす操作です。同じAPI・テーブルを指定すればdevと同じ商品・売上を参照します。AWSへの配備ではありません。

## つまずきと残っている範囲

ブラウザー試験では、読み込み途中の行数や、親fieldsetが無効なままのボタンを操作する待機不足を検出しました。新しいdocumentと結果の表示、実効的な:disabled、50行の描画完了を待つように修正しています。画面の入力準備中のロックを外して試験を通す変更はしていません。

実AWS、認証・権限、他ブラウザー、負荷、複数ページの同一時点性、画面終了後の再送再開は未対応・未検証です。大きな履歴の応答上限や複数プロセスのカーソル鍵共有も後続Dayで確認します。

## 今回作ったものと次回

売上登録から、検索・詳細・訂正・取消・履歴の確認までを画面でつなぎました。金額の意味、保存時の商品情報、版と再送を画面でも区別しています。

次のDay 15では、日別・月別・商品別の集計APIを作る予定です。Day 14の実装とこの記事のレビュー承認・PRマージ後、開始指示を受けて着手します。Qiita操作は別途の指示を待ちます。

公式資料の確認日：2026年12月6日。実装前に採用版へ同梱されたNext.jsのpage・Route Handler資料も確認しました。
