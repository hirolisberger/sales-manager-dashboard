# 【Day 25】25日で作った売上管理システムを振り返る　最初に決めた1,430円は再現できたか

シリーズは **Next.js・Python・MiniStack・AWSで作る売上管理システム** です。2026年12月25日（日本時間）に公開予定です。

## はじめに

「コーヒーを2杯で登録したけれど、実際は1杯だった。もう1件は二重に登録してしまった」

[Day 1の要件定義](https://github.com/hirolisberger/sales-manager-dashboard/blob/3b4292f901f7e3553c5a19a9e286304348b4810b/qiita/day01-requirements-and-architecture.md)では、このような訂正と取消を経た売上を、紙の上で計算しました。答えは1,430円。当時はまだ、画面もAPIもありませんでした。

最終回では、同じ単価と数量で売上を登録し、画面の集計とダウンロードしたCSVを照合します。実はこの例、大事な点を見落とすと、集計を間違えていても1,430円になります。

## この記事の到達点

- 訂正・取消の後に残る取引を、日別、月別、商品別、CSVで確認する
- 新しい作業用コピーで、ログインからCSV取り込みまでの自動テストを再現する
- MiniStackで確かめたことと、AWSへ配備して分かったことを振り返る

[前回の監視と復旧](https://github.com/hirolisberger/sales-manager-dashboard/tree/day24)までの成果を含む[全25回の目次](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/SERIES.md)も用意しました。

## 1. 1,430円が二度出てくる

初日の設計例では12月を使いました。自動テストでは、過去日として扱えるように2025年1月の架空の取引を使います。

| 売上 | 計上日 | 登録時 | 変更後の集計額 |
| --- | --- | --- | ---: |
| A | 1月1日 | コーヒー550円×2、紅茶330円×1 | コーヒーを1杯に訂正し880円 |
| B | 1月1日 | 紅茶330円×2 | 二重登録として取り消し0円 |
| C | 1月2日 | コーヒー550円×1 | 550円 |

登録直後は2,640円です。Aのコーヒーを1杯減らすと2,090円。さらにBの660円を集計から外すと1,430円になります。

ここで、Aの登録時の金額を見てください。550円×2＋330円も **1,430円** です。もし訂正前のAだけを返していたら、合計額のテストは通ってしまいます。コーヒー2杯と紅茶1杯という商品別の数量まで一致します。

そこで、最終確認では次の値も検査しました。

| 観点 | 期待した値と結果 |
| --- | --- |
| 集計対象の売上ID | AとCの2件。Bは履歴に残り、集計には含まれない |
| 日別 | 1月1日が880円、1月2日が550円 |
| 月別 | 1月が1,430円。取引2件、数量3 |
| 商品別 | コーヒーは2取引で2杯・1,100円。紅茶は1取引で1杯・330円 |
| CSV | Aの2明細とCの1明細。合計1,430円 |

商品ごとの取引件数を足すと3件ですが、Aは両方の商品に登場します。全体の取引件数は2件です。[HTTP結合試験](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/scripts/day20_workflow.py)では、CSVを商品IDで絞り、売上IDの重複を除いた件数、数量、金額を商品別集計と照らし合わせています。

## 2. 後から変更されるものを分けて保存した

たとえば翌日にコーヒーの標準単価を600円に変更しても、この取引の単価は550円です。商品マスタの値は入力時の初期値として使い、売上明細に取引時の値を残しました。

同じ売上を訂正するときは、売上IDを保って版を進めます。検索に使う日別のデータ、詳細画面で読む現在の売上、変更履歴、再送時に返す結果をまとめて書き込みます。履歴を合計してしまうと訂正前の金額まで加算されます。集計では現在の有効な売上だけを読みます。

もう一つ役に立ったのは、金額が変わらない訂正の試験です。Cの計上日を2月1日に移すと、1月は880円、2月は550円になります。1月2日に戻すと、1月の集計も1,430円に戻りました。日付を移したときに、元の日付の検索結果が残ってしまう不具合を検出できます。

## 3. 手元で一連の処理を試す

作業場所は[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day25)のルートです。Node.js 24.22.2、npm 11.19.1、Python 3.14.9、uv 0.13.6、Docker Compose、Google Chromeを使います。下記は `node`、`npm`、`uv` がPATH上にある場合の手順です。詳しい準備と期待値は[コマンド解説](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/DAY25_COMMANDS.md)にまとめました。

2026年12月21日にmacOS上で、既存のパッケージキャッシュを使い、新しい作業用コピーにロックファイルから依存を導入しました。

```sh
npm --prefix apps/web ci --no-audit --no-fund
uv sync --project apps/api --locked
```

Dockerを起動します。MiniStackがすでに同じ構成で動いている場合は、次の1行目を省略できます。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
uv run --project apps/api --locked python scripts/verify_day20_e2e.py
```

API、Next.jsの本番ビルドとサーバー、テスト用ブラウザーはスクリプトが準備します。実AWSの認証情報や手動ログインは不要です。結果から主な項目を抜粋します。

```json
{
  "status": "passed",
  "real_ministack": true,
  "real_aws": false,
  "api_check_count": 8,
  "browser": {
    "status": "passed",
    "test_count": 4,
    "viewport_widths": [1365, 390],
    "synthetic_api": false
  }
}
```

Chromeで幅1,365pxと390pxのそれぞれについて、商品登録からCSVの入出力までの操作と、入力エラー・未ログイン時の表示を確認しました。HTTPの試験では、同じCSVを再取り込みしても追加の売上が0件になることも検査しています。

最後に、[Day 24](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/qiita/day24-operations-monitoring-and-recovery.md)の復旧試験も実行しました。

```sh
uv run --project apps/api --locked python scripts/verify_day24_operations.py --ministack
```

こちらはAに相当する1件だけを使う別の試験です。訂正直後にバックアップを作り、その後で取り消します。元の表では取消後の集計が0円、別の表に復元した売上は訂正後の880円でした。復元時点より後の正しい取消を見落とすと、営業再開時に売上を過大計上してしまいます。

検証用の一時データは各スクリプトが片付けます。今回自分で起動したMiniStackだけを最後に停止します。

```sh
docker compose --env-file /dev/null -f compose.yaml down
```

## 4. AWSに配備して初めて分かったこと

[Day 3](https://github.com/hirolisberger/sales-manager-dashboard/tree/day03)でMiniStackを選んだ理由の一つは、検証した条件でCognitoを含むログインの流れを手元で繰り返せたことです。毎回別のユーザープール、テーブル、バケットを作れるので、テスト後のデータが次の試験に混ざりません。

それでも[Day 23のAWS検証](https://github.com/hirolisberger/sales-manager-dashboard/blob/day23/docs/DAY23_REVIEW.md)では、ログインに成功した直後に商品を登録できませんでした。ローカルで使っていた実行環境の判定が、AWS上の業務処理を拒否していたためです。

修正後はログイン、商品一覧、商品登録、売上登録、集計、CSV出力、CSV取り込みの7項目を確認し、Webを非公開に戻しました。Day 25ではその記録を参照しました。今回の自動試験は手元で実行し、AWSの再公開や再配備は行っていません。

ここから持ち帰ったのは、動作確認の終点を先に決めることです。次に配備するときも、管理者が商品を登録し、その商品を売り、集計とCSVで同じ取引を確認するところまでを一つの試験にします。

## 5. 次に検証したいこと

1. **通知が担当者に届くまで**。CloudWatchの判定は手元で模擬し、通知経路はMiniStackのSNSとSQSで確認しました。実際のログから通知までの時間と、復帰の判断は実環境で検証する必要があります。
2. **復元から業務再開まで**。[DynamoDBのポイントインタイムリカバリ](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Point-in-time-recovery.html)で別の表に復元し、差分の回収や切り戻しも含めて所要時間を計測したいです。
3. **売上が増えたときの集計**。複数ページを読む間の更新、長期間の集計にかかる時間、読み取り量は、今回の少量のデータだけでは評価できません。

[最終確認記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/DAY25_REVIEW.md)と[運用・撤去の確認表](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/DAY25_OPERATIONS.md)に、確認済みの範囲と今後の作業を分けて残しました。

## 全25回の読みどころ

| 読みたい内容 | 該当回 |
| --- | --- |
| 何を作り、どこに何を保存するか | [Day 1〜4　要件・開発環境・データ設計](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/SERIES.md#day-01-04) |
| 売上の重複や二重計上を防ぐ方法 | [Day 5〜10　APIと履歴](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/SERIES.md#day-05-10) |
| 画面から登録し、結果を集計する方法 | [Day 11〜16　画面とダッシュボード](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/SERIES.md#day-11-16) |
| CSV・ログイン・テスト・CI | [Day 17〜21　入出力と品質管理](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/SERIES.md#day-17-21) |
| AWSへの移行で起きた問題と復旧 | [Day 22〜25　配備と運用](https://github.com/hirolisberger/sales-manager-dashboard/blob/day25/docs/SERIES.md#day-22-25) |

## まとめ

最初に決めた1,430円を、動くシステムで再現できました。ただ、今回いちばん役に立った問いは「いくら売れたか」に続く「どの取引がその金額に含まれているか」でした。答えを売上ID、明細、訂正履歴までたどれるようにしたことで、同じ金額に見える二つの結果を区別できました。

ここまで全25回、お読みいただきありがとうございました。
