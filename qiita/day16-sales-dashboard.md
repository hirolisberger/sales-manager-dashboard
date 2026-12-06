# 【Day 16】売上ダッシュボードを作る：期間・日別/月別・商品別の集計を画面へ

シリーズ：**Next.js・Python・MiniStack・AWSで作る売上管理システム**

公開予定：2026年12月16日（日本時間）。開発・レビューとQiita公開は別に管理します。

## はじめに

Day 15では、指定期間の日別・月別・商品別集計を返すPython APIを作りました。今回はNext.jsからそのAPIを読み、税込売上・売上件数・販売数量、売上推移、商品別の内訳を表示します。

期間の総売上が同じでも、「売上がなかった日」と「0円の売上があった日」は異なります。また、商品別の売上件数を足しても、全体の売上件数になるとは限りません。金額のグラフだけでなく、件数と数量も確かめられる画面にします。

## この記事の到達点

- 過去を含む期間、日別/月別、商品を指定して集計する
- 売上推移を棒グラフと正確な値の表で確認する
- 0件・取得失敗・集計上限超過を区別する
- 訂正・取消後のAPIの金額と画面を照合する

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)、前回の[Day 15完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day15)を参照してください。今回の参照タグはday16を予定していますが、この記事の作成時点ではレビュー前で未作成です。承認・PRマージ後にタグを作成し、Qiita公開前にリンクを確認します。

確認環境はmacOS arm64、Node.js 24.22.2 / npm 11.19.1、Next.js 16.4.6 / React 19.3.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33です。依存関係とロックファイルは変更していません。公式資料は2026年12月6日に確認しました。Webの最新資料と採用版に差があるため、実装時にはインストール済みNext.js同梱資料も確認しています。

## 1. 集計専用ページを追加する

`/dashboard`に次の要素を置きます。ホームとナビゲーションから移動できます。

| 領域 | 内容 |
| --- | --- |
| 集計条件 | 開始日、終了日、日別/月別、商品 |
| 主要指標 | 税込総売上、売上件数、販売数量 |
| 売上推移 | 棒グラフと開閉式の集計明細表 |
| 商品別売上 | 現在の商品名、税込金額、売上件数、数量 |

期間の両端を含め、最大366日とします。省略時は日本時間の今月1日から本日まで。月別へ切り替えても、指定期間を月全体へ勝手に広げません。

フォームはGETで送信し、条件をURLに残します。たとえば、年をまたぐ4日間なら次の形です。

```text
/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=day
```

画面側でも日付・期間・商品UUID・単位を検証します。同じキーを繰り返したURLや未知の条件もエラーにし、不正な条件では集計APIを呼びません。

## 2. Next.jsサーバーからAPIを取得する

ページはServer Componentとし、Pythonへ次の2本を並列に送ります。

```text
GET /reports/sales?start_date=2025-12-31&end_date=2026-01-03&group_by=day
GET /reports/products?start_date=2025-12-31&end_date=2026-01-03
```

商品を指定したときは、両方に同じproduct_idを付けます。商品別APIにはgroup_byを付けません。

ページからサーバー側でデータを取得する役割分担は、[Next.jsのServer/Client Components資料](https://nextjs.org/docs/app/getting-started/server-and-client-components)を参考にしました。「最新の状態に更新」だけは既存のClient Componentを再利用しています。

取得はno-store、リダイレクト拒否、各要求5秒です。API_BASE_URLはサーバー専用の環境変数で、現段階ではloopbackのHTTPだけを許可します。ブラウザーからPythonへ直接接続せず、Cookieや認証情報も転送しません。

## 3. 数値が来たら、そのままグラフにしない

HTTP 200でも、本文の形式や合計が不正なら表示できません。実行時に次を確認します。

- 金額・件数・数量は非負の安全な整数
- 日別/月別の期間行がそろい、順序・ゼロ補完・合計が一致する
- 商品行のIDが昇順で重複せず、指定商品以外が混ざらない
- 商品別の金額・数量と全体の合計が一致する
- 2本のAPIの総売上・件数・数量が一致する

合計の照合ではBigIntを使い、検証途中の加算でも数値を失わないようにします。[BigIntの資料](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt)

商品別の件数は、合算して全体件数と比較しません。コーヒーと紅茶を一緒に売った取引は、両商品の件数に現れますが、全体では1件です。

2本の合計が一致しない場合は途中の数値を表示せず、再取得を案内します。ただし、**一致したことは同じ時点のスナップショットの証明にはなりません。** 複数日のQueryと別々のAPI要求を一つのトランザクションにしていないため、取得中に売上が変わる可能性は残ります。

## 4. 棒グラフと表を一緒に用意する

今回は追加のチャートライブラリを導入せず、SVGで金額の棒を描きます。各棒と図にtitleを付け、図の説明に期間・合計と表への案内を記載しました。[SVGのtitle資料](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Element/title)

棒の座標に変換するときだけ比率を整数化します。金額自体は丸めません。小さい非ゼロ値は最低1の高さにするため、棒の高さだけで正確な金額を読み取る前提にはせず、表で税込金額・件数・数量を確認できるようにします。

### 実装中につまずいたこと

最初はSVGのtitleへ、式と文章を分けて渡していました。隔離Chromeで本番画面を検証したところ、Reactのhydration不一致を検出しました。開発モードの詳細で原因を確認し、titleの子をテンプレート文字列一つへ変更しました。

```tsx
<title>{`${report.group_by === "day" ? "日別" : "月別"}の売上推移`}</title>
```

Reactの[title資料](https://react.dev/reference/react-dom/components/title)でも、変数を含むtitleは一つの文字列として渡す方法が説明されています。修正後は、本番ブラウザー検証でJavaScript例外が出ないことを確認しました。

390pxでは条件と指標を縦に並べます。表とグラフはそれぞれの領域内で横スクロールし、ページ全体を横にはみ出させません。

## 5. 0件と失敗を分ける

取得に失敗したときに0円を表示すると、店舗の売上が0だったように見えてしまいます。

| 状態 | 画面の扱い |
| --- | --- |
| 売上なし | 0円・0件・数量0と登録へのリンク |
| 0円の有効な売上 | 0円・1件・数量1などを表示し、空結果扱いしない |
| 通信失敗・不正な応答 | 安全な接続エラー。内部本文は表示しない |
| 集計の読取予算・数値上限超過 | 期間や商品を絞る案内。途中の合計は表示しない |
| 取得中の変更検出・2本の合計不一致 | 再取得の案内 |
| 商品名の取得だけ失敗 | 集計は表示し、商品IDと注意を表示 |

商品名は現在のマスタから取得します。無効商品も過去の売上には残るため、候補から除きません。取引時の商品名は売上詳細で確認します。候補は既存処理の最大1,000件を使い、上限超過や取得失敗時に途中の候補を完全な一覧として扱いません。

## 6. MiniStackと実APIで確認する

全コマンドと一つずつの意味は[DAY16_COMMANDS.md](https://github.com/hirolisberger/sales-manager-dashboard/blob/day16/docs/DAY16_COMMANDS.md)を参照してください。この手順書リンクはレビュー後のday16タグを参照する予定で、現時点では未作成です。Qiita公開前に有効性を確認します。

すべてsales-manager-dashboard/で実行します。導入済み環境で、各ターミナルに次を設定します。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

CでMiniStackを起動し、Day 15と同じ専用テーブルへ架空データを準備します。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day15_reports.py --prepare-review
```

既に確認用テーブルがあれば上書きしません。手動でデータを変更していれば期待値も変わります。

AでPython APIを起動し、動かしたままにします。

```sh
APP_ENV=local STORE_ID=demo AWS_ENDPOINT_URL=http://127.0.0.1:4566 \
  DYNAMODB_TABLE=sales-manager-test-day15-review \
  .tools/uv/bin/uv run --project apps/api --locked \
  sales-manager-api --env-file apps/api/.env.example --port 8000
```

BでNext.jsを起動します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

ブラウザーで `http://127.0.0.1:3000/dashboard?start_date=2025-12-31&end_date=2026-01-03&group_by=day` を開きます。

| 確認 | 期待値 |
| --- | --- |
| 指標 | 1,430円・売上3件・数量4 |
| 日別 | 12/31は880円、1/1は0円、1/2は550円、1/3は0円 |
| 月別 | 2025-12は880円、2026-01は550円 |
| 商品別 | コーヒー1,100円、紅茶330円 |
| 紅茶で絞り込み | 330円・1件・数量1 |
| 1/3だけ | 0円・1件・数量1 |

本番モードを手元で確認する場合は、BのdevだけをCtrl+Cで終了し、buildの成功後にstartを実行します。**AとMiniStackは起動したまま**にします。dev/startは画面の起動方式であり、同じAPI・テーブルなら同じ保存データを参照します。

```sh
npm --prefix apps/web run build
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

## 今回の検証結果

Nodeの402件、Pythonの412件、API仕様6グループ、本番ビルド、TypeScript、Biomeが成功しました。擬似APIの本番Chromeは24項目、実MiniStackは本番Chrome13項目と隔離した開発モード1項目の計14項目が成功しています。既存ホーム画面の12項目も確認しました。さらに次の2本でブラウザーを操作します。先にBを停止して本番ビルドを作成し、Google Chromeを用意します。

```sh
node scripts/verify_day16_web.mjs
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day16_live.py
```

1本目は擬似APIなのでMiniStack不要です。2本目はMiniStackが必要で、一時の実API・テーブル・Next.jsを自分で起動するため、Aは不要です。各コマンドは独立して実行します。検証用のサーバー・Chromeプロファイル・実接続の一時テーブルを後片付けし、既存のMiniStackや手動確認用データを保持します。

検証件数と制限は[レビュー記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day16/docs/DAY16_REVIEW.md)へ残します。このリンクもday16タグ作成後、Qiita公開前に有効性を確認します。

実AWS・認証・IAM・デプロイ、負荷や費用、他ブラウザーとスクリーンリーダーの実機操作は未検証です。今回のアプリは認証前のlocal/test専用です。

## まとめと次回

集計APIと同じ条件を持つダッシュボードを作り、日別・月別の推移と商品別の内訳を表示しました。0円の有効取引、空結果、取得失敗を分け、表で正確な金額・件数・数量を確認できるようにしました。

Day 16の実装と記事はレビュー対象です。承認とPRマージ後、別途の開始指示を受けてDay 17のCSV出力・S3保存へ進みます。Qiita投稿は別途の許可で行います。
