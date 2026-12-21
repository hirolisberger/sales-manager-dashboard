# Day 24　監視と復旧の動作確認

**すべてターミナルC** でリポジトリ直下の `sales-manager-dashboard/` から実行する。ターミナルAのAPI、BのNext.js、ブラウザーは起動不要。AWSへのログインもWebの再公開も不要。手順1〜3はDocker不要、手順4〜6だけDocker Desktopを使う。

## 1. ブランチと検証ツールを確認する

```sh
git branch --show-current
export UV_CACHE_DIR="$PWD/.cache/uv"
.tools/uv/bin/uv --version
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/aws --locked
```

- レビュー中は `feature/day24` を確認する。すでに同じブランチなら切り替え不要。完成版のタグを直接開いたときはブランチ名が空になる。
- `export` はこのターミナルでuvのキャッシュ先を指定する。以降は[開発環境](DEVELOPMENT.md)のuv 0.13.6を使用。別の場所に導入済みなら `.tools/uv/bin/uv` を `uv` に読み替える。
- 最後の2行はPython 3.14.9のAPIとCloudFormation検査用の仮想環境をロック通りに同期する。初回はダウンロードが発生し得る。手動での仮想環境の有効化は不要。

## 2. エラーと復帰の判定を試す

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day24_operations.py
```

- 200、401、503、503、200の順に、1期間に1リクエストと仮定してLambdaの入口を呼ぶ。依存先の失敗を模擬し、入力や例外本文を出力しないことも検査する。
- `"modelled_transitions": ["ALARM", "OK"]` と `"ministack": false` なら成功。連続する503で異常通知が2回出ない。ここでの `false` は正常で、まだMiniStackへ接続していない。

## 3. 監視設定とAPIを検査する

```sh
.tools/uv/bin/uv run --project infra/aws --locked --offline cfn-lint -r ap-northeast-1 -t infra/aws/template.yaml infra/aws/monitoring.yaml
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests/test_lambda_handler.py apps/api/tests/test_api.py scripts/test_day24_operations.py -q
```

- 1行目は東京リージョンのリソース仕様を使い、既存スタックと監視用YAMLを静的に検査する。何も表示せずにプロンプトに戻れば正常。AWSへの送信や変更セットの作成は行わない。
- 2行目の目安は `62 passed`。模擬したDynamoDBの失敗からAPIの503と要求IDを確認する。権限外の拒否、秘密情報の除外、アラームの送信先、復元データの不一致、通知未着時の失敗と片付けも検査する。

## 4. MiniStackを確認する

```sh
docker compose --env-file /dev/null -f compose.yaml ps
```

**すでに `aws-local` が `healthy` なら手順5へ進む。** 別のプロジェクトがポート4566を使っている場合は、相手を確認するまで進めない。既存のコンテナやボリュームは消さない。

起動していないときだけ次の2行を実行する。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
```

1行目はMiniStack 1.5.33をバックグラウンドで起動し、ヘルスチェックの成功を待つ。2行目で `healthy` と `127.0.0.1:4566` を確認する。端末は入力できる状態でよい。初期データの手動登録は不要。

## 5. 通知の受信と売上の復元を試す

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day24_operations.py --ministack
```

`--ministack` を付けると、手順2に続き、ローカルのSNSからSQSへ通知し、一時テーブルに架空の売上を作る。訂正後のバックアップを別名の表に復元して比較する。接続先は `http://127.0.0.1:4566` 固定。毎回名前を変え、テスト用の認証情報を使う。通常のアプリ用テーブルの初期化やリセットは行わない。

以下は**期待する出力例**。ターミナルに貼り付ける必要はない。

```json
{
  "modelled_transitions": ["ALARM", "OK"],
  "ministack": true,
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

- 通知は状態変化の模擬結果をローカルのキューで受け取る。実際のメールは送らない。
- 元表では取消後の版3、復元先は訂正後の版2。元表の集計0円、復元先の日別合計と再生成CSVの合計880円を確認する。CSVはメモリー上で生成する。
- 11件は商品、コード予約、初期化記録、売上本体、日別コピー、履歴、再送記録を合わせた項目数。売上は1件。元と同じキーで登録を再送しても復元先の項目は変わらない。
- 最後の `true` はテスト用のテーブル2件、バックアップ、購読、キュー、トピックの削除処理がエラーなく終了したことを表す。通常の画面には試験データが残らない。

## 6. 今回起動した場合だけ停止する

```sh
docker compose --env-file /dev/null -f compose.yaml down
```

手順4で自分が起動した場合だけ実行する。名前付きボリュームを残すため `-v` は付けない。以前から起動していた場合はそのまま使える。

## 失敗したとき

- `EndpointConnectionError` なら手順4に戻る。Dockerの起動とMiniStackの起動は別々に確認する。
- `ModuleNotFoundError` や `cfn-lint` の未導入なら手順1の両方の `sync` を確認する。プロジェクト名を入れ替えない。
- ほかのエラーや強制中断時は、今回の `sales-manager-test-day24-` で始まる一時資源が残る可能性がある。所有者と作成時刻を確認するまで削除しない。共有するのは失敗した手順とエラー名にとどめる。
- 成否の判断、配備前に残る確認、実際の障害時の対応は[検証記録](DAY24_REVIEW.md)と[運用手順](DAY24_OPERATIONS.md)を参照する。
