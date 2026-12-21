# 【Day 24】売上管理システムの障害に備える　Lambdaの503を検知し、DynamoDBから売上を復元する

シリーズは **Next.js・Python・MiniStack・AWSで作る売上管理システム** です。2026年12月24日（日本時間）に公開予定です。

## はじめに

> 保存結果を確認できませんでした。

[Day 23](https://github.com/hirolisberger/sales-manager-dashboard/tree/day23)で売上管理システムをAWSに初めて配備したとき、ログインには成功しました。ところが、商品を登録しようとすると、このメッセージが表示されました。CSV出力も失敗しました。

原因は、APIに残っていた実行環境の判定です。認証を通過しても、AWS上で商品登録やCSV出力の処理に進むと、APIがHTTP 503を返していました。判定を修正すると、売上登録やCSVの入出力まで確認できました。

次に同じ障害が起きたら、利用者から連絡が来る前に気づけるでしょうか。Day 24では、この503を手がかりに、Lambdaで何を記録し、どのタイミングで通知するかを考えます。

後半では、売上データの復旧も試します。架空の売上を訂正した直後にバックアップを取り、その後で売上を取り消します。別のテーブルに復元したとき、金額と履歴がどの時点まで戻るかをMiniStackで確かめます。

## この記事の到達点

- Lambdaの実行エラーと、アプリが返すHTTP 503を分けて監視する
- 要求IDで失敗を追えるようにし、認証情報や入力内容を通知に含めない
- MiniStackで異常と復帰の通知を受け取り、訂正後の売上を別テーブルへ復元する
- 復元した売上の金額、履歴、CSV、再送結果を照合する

Day 23のAWS環境は非公開のままです。今回はCloudWatchの設定をYAMLで作り、判定を手元で模擬しました。通知の受け渡しとDynamoDBの復元にはMiniStackを使いました。実AWSへの監視設定の適用、メールの受信、実データの復元は行っていません。

## 1. 関数の実行結果とHTTPの応答を分けて見る

Web用LambdaからAPI用Lambdaを同期呼び出ししています。FastAPI側で保存先のエラーを捕まえると、呼び出し元に次のような結果を返せます。

```python
return {"statusCode": 503, "body": "..."}
```

このときPythonの関数は戻り値を返して処理を終えています。[Lambdaの `Errors`](https://docs.aws.amazon.com/lambda/latest/dg/monitoring-metrics-types.html) は関数の実行エラーを数えるため、この503を `Errors` だけで見つけることはできません。

そこで[API用Lambdaの入口](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/apps/api/src/sales_manager_api/lambda_handler.py)で、HTTPステータスが500〜599のときだけ次の形式で1行出力します。IDは架空の例です。

```json
{"event":"sales_api_5xx","status":503,"request_id":"00000000-0000-4000-8000-000000000001"}
```

`request_id` はAPI側で発行するIDです。保存先の障害を再現したテストでは、応答ヘッダー、エラー本文、ログのIDが一致しました。アプリの初期化中に失敗した場合は、Lambdaの入口でIDを発行して応答ヘッダーに付けます。

商品名、金額、売上ID、Authorization、Cookie、例外本文はこのログに含めません。売上の訂正者や理由を調べるときは、管理者としてログインし、対象の売上IDから履歴をたどります。

## 2. 何を何件で通知するか

[監視用CloudFormationテンプレート](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/infra/aws/monitoring.yaml)に、ログのメトリクスフィルター1個とアラーム5個を定義しました。

| 見たい異常 | 指標 | 対象 |
| --- | --- | --- |
| 例外やタイムアウトで関数の実行に失敗した | `Errors` | APIとWebに各1個 |
| 呼び出しが制限された | `Throttles` | APIとWebに各1個 |
| APIがHTTP 5xxを応答した | `ApiHttp5xx` | APIに1個 |

APIのログから件数に変換する部分を抜粋します。

```yaml
FilterPattern: '{ $.event = "sales_api_5xx" }'
MetricTransformations:
  - MetricNamespace: {Fn::Sub: "SalesManager/${ApplicationStack}"}
    MetricName: ApiHttp5xx
    MetricValue: "1"
    DefaultValue: 0
```

[CloudWatch LogsのJSONフィルター](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html)で一致した行を1件ずつ数えます。要求IDは失敗時のログ検索にだけ使い、指標はアプリのスタック単位で集計します。

検証用のため、1分間に1件でも発生したら異常とする設定にしました。[CloudWatchアラーム](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/AlarmThatSendsEmail.html)が `ALARM` と `OK` に変わると既存のSNSトピックに通知する設計です。データが欠けた期間は `notBreaching` にしています。通信が途絶えても `OK` になり得るので、復旧時には実際に失敗した操作をもう一度確認します。

## 3. 503が2回続いたときの通知を試す

以降は[Day 24のコード](https://github.com/hirolisberger/sales-manager-dashboard/tree/day24)を使います。作業場所は `sales-manager-dashboard/` 直下です。手元ではmacOS、Python 3.14.9、uv 0.13.6、cfn-lint 1.63.0、Docker ComposeとMiniStack 1.5.33を使いました。uvはPATH上にある想定です。リポジトリ内のuvを使う場合は[コマンド解説](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/docs/DAY24_COMMANDS.md)を参照してください。

```sh
uv sync --project apps/api --locked
uv sync --project infra/aws --locked
uv run --project infra/aws --locked --offline cfn-lint -r ap-northeast-1 -t infra/aws/template.yaml infra/aws/monitoring.yaml
uv run --project apps/api --locked python scripts/verify_day24_operations.py
```

ここまではDockerもAWSへのログインも不要です。1期間に1回だけリクエストが来ると仮定し、最初の状態を `OK` とします。

| 順番 | 応答 | 状態 | 通知 |
| --- | ---: | --- | --- |
| 1 | 200 | OK | なし |
| 2 | 401 | OK | なし |
| 3 | 503 | ALARM | ALARM |
| 4 | 503 | ALARM | なし |
| 5 | 200 | OK | OK |

結果の `modelled_transitions` は `["ALARM", "OK"]` でした。連続する503のログは2件、異常への遷移は1回です。

ここでつまずいたのが、MiniStackの `TestMetricFilter` でした。今回の環境では `InvalidOperationException` になりました。そのためログの内容と判定の順序はPythonで検査し、次の手順では模擬した状態をローカルのSNSに送ってSQSで受け取ります。CloudWatch側の実際の評価タイミングやメール配送は別途確認が必要です。

## 4. 訂正と取消の間にバックアップを作る

MiniStackがすでに `127.0.0.1:4566` で起動していれば、以下の最初の行は省略できます。通常のWebサーバーとAPIサーバーは使いません。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
uv run --project apps/api --locked python scripts/verify_day24_operations.py --ministack
```

[検証スクリプト](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/scripts/verify_day24_operations.py)は試験ごとに専用のテーブルを作ります。架空の取引に対して、画面からも使用している売上処理を呼び出しました。

| 操作 | 元の表の版 | 集計対象の金額 |
| --- | ---: | ---: |
| コーヒー550円を2杯、紅茶330円を1杯登録 | 1 | 1,430円 |
| コーヒーを1杯に訂正 | 2 | 880円 |
| ここでオンデマンドバックアップを作成 | 2 | 880円 |
| バックアップの準備完了後に取消 | 3 | 0円 |

取消済みの売上にも金額と履歴は残ります。集計からは除外されるため、元の表の合計は0円です。この時点でバックアップから別の表に復元すると、どちらの状態が読めるでしょうか。

## 5. 戻った金額と、戻してはいけない変更を照合する

確認結果を抜粋します。

```json
{
  "queue_received": ["ALARM", "OK"],
  "restored_yen": 880,
  "restored_csv_rows": 2,
  "restored_version": 2,
  "source_version": 3,
  "restored_items": 11,
  "replay_without_write": true,
  "cleanup_completed": true
}
```

復元先は訂正直後の版2、元の表は取消後の版3でした。11件は商品や履歴などを含むDynamoDBの項目数です。売上は1件だけです。

特に確認したのは次の3点です。

1. **一覧と明細の一致**。売上本体と日別検索用のコピーが一致し、日別集計も再生成したCSVの2明細も合計880円でした。
2. **訂正の経緯**。登録と訂正の履歴があり、操作者、訂正理由、変更前の1,430円と変更後の880円を照合できました。
3. **登録の再送**。初回と同じキーで同じ内容を送ると、初回の応答が返りました。現在の売上は版2のままで、復元先の項目は1件も変わりませんでした。

今回の取消は復元時点を見分けるための試験です。実際に行われた正しい取消なら、版2のまま営業を再開すると売上を880円過大に計上します。復元点より後に行われた正当な操作を洗い出す必要があります。

テストで作った表やバックアップ、通知用の資源はスクリプトが片付けます。今回自分でMiniStackを起動した場合だけ、最後に次を実行します。既存の名前付きボリュームは残ります。

```sh
docker compose --env-file /dev/null -f compose.yaml down
```

## 6. 実際の障害ならどこまで戻すか

Day 23のようにアプリの判定が原因なら、データを保持してアプリを修正します。1件の誤入力なら、履歴を残して訂正します。広い範囲のデータが欠けた場合に、書き込みを止め、別の表への復元を検討します。

AWS用の定義では、業務テーブルで[DynamoDBのポイントインタイムリカバリ](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/PointInTimeRecovery.Tutorial.html)を有効にしています。直近の[トランザクションがバックアップへ反映される途中](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html)では、一部の変更しか復元されない可能性があります。復元後も、本体と履歴、日別コピー、再送記録の照合が重要です。

セッションや署名鍵は売上テーブルと別に管理します。CSVも売上の全履歴を持っていないため、必要に応じて復元した売上から作り直します。実環境の権限、費用、再開条件は[運用手順](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/docs/DAY24_OPERATIONS.md)にまとめました。

## まとめ

「ログインできる」と「商品を登録できる」は別々の確認項目です。今回は503を追うためのログと監視設定を作り、架空の売上で復旧後の金額と履歴を確かめました。実AWSでの通知の到着、復旧時間、テーブルの切り替えは未検証です。

公式資料は2026年12月21日に確認しました。[検証記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day24/docs/DAY24_REVIEW.md)に実施範囲を残しています。次回のDay 25では、ここまでに作った売上管理システムを通して振り返ります。
