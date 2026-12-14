# 【Day 20】商品登録からCSVまで自動確認する：結合テストとPlaywrightのE2Eテスト

シリーズ：**Next.js・Python・MiniStack・AWSで作る売上管理システム**

公開予定：2026年12月20日（日本時間）。開発・レビューとQiita公開は別に管理しています。

## はじめに

商品を登録できる、売上を訂正できる、CSVをダウンロードできる。それぞれを確認しても、訂正した金額がダッシュボードとCSVへ同じように反映されるかは、機能をつなげて確かめる必要があります。

Day 20では、Day 19までに作った機能へ結合テストと画面E2Eテストを追加しました。ログインから商品・売上の登録、検索、訂正・取消、集計、CSV出力・取り込みまでを、使い捨てのローカル環境で確認します。

## この記事の到達点

- HTTPを通して認証・業務処理・MiniStackの保存先をつなげて検証する
- 実際の画面フォームをPlaywrightで操作する
- 2,640円→2,090円→1,430円という期待値を、集計とCSVで確認する
- テスト専用データを作り、失敗時も後片付けする
- ログやブラウザーの記録へ認証情報を残さないようにする

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)、[Day 19完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day19)を参照してください。今回の完成版はレビュー・PRマージ後の[day20タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day20)で共有する予定です。タグは現時点では未作成のため、Qiita公開前にリンクを確認します。

確認環境はmacOS arm64、Node.js 24.22.2 / npm 11.19.1、Next.js 16.4.6 / React 19.3.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33、インストール済みのGoogle Chromeです。Playwright Test 1.66.0を開発依存へ追加し、package-lock.jsonで固定しました。公式資料は2026年12月14日に確認し、Next.js採用版に同梱されたPlaywrightのガイドも読みました。

## 1. 単体・結合・画面E2Eの役割を分ける

| 種類 | 今回の役割 |
| --- | --- |
| 単体・アプリ内テスト | 入力、整数円の計算、保存条件、集計、認証などの境界を細かく確認する |
| HTTP結合テスト | 実CognitoログインからPython API、DynamoDB、S3までを呼び出し、状態の変化を確認する |
| 画面E2Eテスト | ブラウザーで入力・保存・検索・ダウンロードし、表示と結果を確認する |

今回の実接続テストでは、MiniStackのCognitoが発行したトークンをPython APIで検証します。既存の業務単体テストが使うidentityのモックは適用しません。

画面E2Eの経路は次のとおりです。

```text
Playwright / Chrome
  → Next.jsの画面・同一オリジンのRoute Handler
  → Python API
  → MiniStackのCognito・DynamoDB・S3
```

画面向けAPIの応答は差し替えず、実際のフォームで商品と売上を登録します。ブラウザーからPython APIやCognitoへ直接HTTP通信した場合、JavaScript例外が発生した場合も失敗にします。

## 2. 先に金額の期待値を決める

Day 1の設計確認に使った金額を、動くシステムでも確認します。以下のS1〜S3は説明用の名前で、実際の売上IDは実行ごとに生成されます。

| 売上 | 計上日 | 明細 | 金額 |
| --- | --- | --- | --- |
| S1 | 対象月1日 | コーヒー550円×2、紅茶330円×1 | 1,430円 |
| S2 | 対象月1日 | 紅茶330円×2 | 660円 |
| S3 | 対象月2日 | コーヒー550円×1 | 550円 |

| 操作後 | 期待する合計 |
| --- | --- |
| 3件を登録 | 2,640円 |
| S1のコーヒー数量を2から1へ訂正 | 2,090円 |
| S2を取消 | 1,430円 |

最後は有効売上2件、明細3行、数量3です。紅茶だけなら330円、コーヒーは1,100円。日別・月別とCSVも同じ条件なら1,430円になることを確認します。

さらに紅茶330円×2をCSVで取り込むと2,090円へ変わります。同じ取込元売上IDをもう一度取り込んでも、追加額は0円であることを確認します。

## 3. PlaywrightでPC幅と390px幅を確認する

設定は`apps/web/playwright.config.ts`、操作手順は`apps/web/e2e/sales-workflow.spec.ts`へ置きました。Playwrightのprojectsを使い、同じシナリオを異なる画面幅で実行します。[Playwrightのprojects](https://playwright.dev/docs/test-projects)

設定の抜粋です。サーバーURLや出力先は、後述するPythonの起動スクリプトが渡します。

```ts
projects: [
  { name: "desktop", use: { viewport: { width: 1365, height: 900 } } },
  { name: "mobile", use: { viewport: { width: 390, height: 844 } } },
],
workers: 1,
retries: 0,
forbidOnly: true,
```

この抜粋は設定の説明で、そのまま単独で実行するコードではありません。390px幅はChromeのビューポートで、スマートフォン実機の検証ではありません。テストは直列で実行し、再試行で失敗を見えなくしない設定にしました。[Playwrightの設定](https://playwright.dev/docs/test-configuration)

画面では次の順に操作します。

1. ログインし、商品2件をフォームから登録する。
2. 売上3件をフォームから登録し、入力中の合計と保存結果を確認する。登録ボタンを二重クリックしてもPOSTは1回となる。
3. 日付で検索してS1の詳細を開き、訂正理由と数量を入力して保存する。
4. S2を取消し、履歴と取消後の操作制限を確認する。
5. 日別・月別のダッシュボードで金額・件数・数量を確認する。
6. CSVを作成してダウンロードし、表示されたメタデータと実ファイルを照合する。
7. CSVファイルを選んで検証・一括登録し、再取り込みで新規登録が0件となることを確認する。
8. ログアウト後は売上詳細を開けず、ログイン画面に業務メニューが残らないことを確認する。

別のシナリオでは、小数の単価・数量をフォームで拒否し、POSTを送らないことを確認します。Cookieを消した状態で業務メニューから遷移した場合も、ログインフォームだけの画面へ戻ることを確かめます。

この2種類を2つの画面幅で実行するため、E2Eの結果は4件です。1件は1操作ではなく、複数の操作とアサーションを含みます。

## 4. テストの起動と後片付けをまとめる

テストするたびに、手動の開発サーバーや売上を使い回すと結果が変わります。`scripts/verify_day20_e2e.py`に、専用資源の作成から終了処理までをまとめました。

- テーブル・バケット・Cognitoプールは実行ごとのランダム名
- APIとNext.jsは空きポートで起動
- Webソースを`.cache/day20-run-*`へコピーし、独立した`next build`と`next start`で確認
- 私用`.env.local`と手動の`apps/web/.next`を使わない
- 終了時は専用資源と一時ファイルを削除し、既存MiniStackとレビュー用データを保持

HTTP試験は2025年1月、PC幅は2026年3月、390px幅は2026年4月を使い、同じテーブル内でも集計対象の期間と商品コードを分けています。

アサーションが失敗してもfinallyで後片付けします。1つの資源の削除が失敗しても他の削除を試し、削除エラーがあれば全体を成功にはしません。ただし、PCの強制終了やDocker自体の停止まで回復を保証するものではありません。

## 5. 手元で実行する

作業ディレクトリは`sales-manager-dashboard/`です。プロジェクト内ツールをまだ導入していない場合は、先に[Day 2完成版の開発手順](https://github.com/hirolisberger/sales-manager-dashboard/blob/day02/docs/DEVELOPMENT.md)を確認してください。

環境設定と導入はターミナルCで行います。`npm ci`を実行する場合は、手動で起動しているターミナルBのNext.jsを先にCtrl+Cで停止します。

```sh
git switch feature/day20
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
```

各行は別コマンドです。uvがプロジェクトの仮想環境を選ぶので、手動のactivateは不要です。Playwrightはインストール済みのGoogle Chromeを使います。

続けてMiniStackを起動し、自動確認を実行します。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py
```

**自動確認ではターミナルA/Bを自分で起動する必要はありません。MiniStackは必要です。** 専用APIとNext.jsをスクリプトが起動し、ブラウザーもheadlessで操作します。ログイン用の入力待ちはありません。

ブラウザーを使わずHTTPの8項目だけを確認する場合は、次を実行します。画面E2Eを省略した結果として記録されます。

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py --api-only
```

詳細な手順と各コマンドの意味は、レビュー・マージ後に[Day 20コマンド解説](https://github.com/hirolisberger/sales-manager-dashboard/blob/day20/docs/DAY20_COMMANDS.md)で参照できる予定です。タグ作成前はリポジトリ内の`docs/DAY20_COMMANDS.md`を確認します。

## 6. CSVは表示とダウンロードの両方を確認する

画面に「保存しました」と表示されても、取得したファイルが期待したものかは別途確認します。

HTTPテストではPythonの`csv.DictReader`で実ファイルを読み、3明細・数量3・合計1,430円を確認します。画面テストではダウンロード操作を行い、次を検証します。

- 先頭にUTF-8のBOMがある
- バイト数が出力結果の`byte_size`と一致する
- SHA-256が出力結果の`sha256`と一致する
- 画面の出力結果が3明細・2件・数量3・1,430円である

この分担により、CSVの合計とAPI集計の一致、画面の表示、ブラウザーからの取得を確認します。同時更新を止めた専用データでの確認であり、複数ページや複数要求をまたぐ任意時点のスナップショットを保証するものではありません。

## 7. 認証情報をテスト成果物へ残さない

今回のテストアカウントはランダムなローカル専用パスワードを使います。一時JSONは権限600、作業ディレクトリは700とし、終了時に削除します。実AWSやGitHubのパスワード・トークンを渡す必要はありません。

Playwrightのtrace、動画、スクリーンショット、storageStateは保存しません。固定のテスト名と結果を残すレポーターを用意し、失敗時のメッセージは親処理で生成パスワード・JWT形式・セッションCookieをマスクしてから保存します。DOMなどの失敗時の一時記録は、非公開ディレクトリと一緒に削除します。

ログのマスクと、例外時にも専用資源を削除する処理には、9件の回帰テストを追加しました。これは補助処理のテストで、実際のCognito/APIや画面E2Eとは分けて数えます。

## 8. つまずいた点

### Python APIとNext.js側のHTTPステータスを区別する

CSV生成のPython APIは新規作成時201、Next.jsの画面用ルートは既存仕様で200を返します。最初の画面テストでは201を期待して失敗しました。呼び出しているルートの仕様へ期待値を合わせました。

### 無効商品の保存済み明細を特定する

商品を無効化した後、過去の売上の計上日を別月へ変更するHTTPテストも用意しました。保存済み明細の`line_id`を省くと、新しい明細へ無効商品を追加する要求となり、409で拒否されます。元の明細IDを渡し、取引時の値を保つ訂正として確認しました。

## 今回の確認結果

2026年12月14日に、次の確認が成功しました。

| 対象 | 結果 |
| --- | --- |
| Pythonテスト | 626件成功。既存617件と補助処理の追加9件 |
| Node.jsテスト | 524件成功 |
| 実HTTP結合 | 8項目成功 |
| 実画面E2E | 1365px・390pxで計4シナリオ成功 |
| API仕様・静的確認 | OpenAPIの6グループ、Ruff、Biome、TypeScript、独立した本番ビルド成功 |

成功時の結果JSONは`status: passed`、`api_check_count: 8`、`browser.test_count: 4`となります。詳細な項目は`docs/TESTING.md`、匿名化した結果例は`docs/examples/day20-verification.json`へ残します。

実AWS、Firefox/WebKit、他OS、負荷性能、CI上の実行は未検証です。今回の「本番モード」はローカルの`next start`であり、AWSへ公開配備した状態ではありません。

## まとめと次回

商品登録から売上の訂正・取消、集計、CSV操作までをつなげて確認できました。単体テストが確認する細かな境界に加え、画面とAPI・保存先をまたぐ不整合を検出するためのテストがそろいました。

次のDay 21では、必要なチェックをCIへ組み込みます。Day 20のレビュー承認・PRマージと、次回の開始指示を受けてから着手します。

AWSの実認証情報は今回とDay 21のローカル検証には不要です。Day 22のIaCで実アカウントを参照する確認から使用し、Day 23のデプロイまでに準備します。ルートユーザーのMFAと一時認証情報を使う方針は、[AWSの管理方法](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html)を参照してください。アカウント・ログイン方式・予算の準備は`docs/AWS_PREPARATION.md`へまとめました。
