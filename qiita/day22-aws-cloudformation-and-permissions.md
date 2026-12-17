# 【Day 22】AWS構成をコードで管理する：IaC・権限・環境分離

シリーズは **Next.js・Python・MiniStack・AWSで作る売上管理システム** です。2026年12月22日（日本時間）に公開予定です。

## はじめに

検証のために売上管理画面を公開した後、いったん外部からアクセスできない状態に戻したい。そんなとき、昨日の売上や出力済みのCSVは残るでしょうか。

今回は、この問いをAWSに環境を作る前に確認します。AWS CloudFormationで構成を定義し、Webを公開するときと、公開を取り消すときの両方の差分をPythonで調べました。

## この記事の到達点

- 売上データの保存先、アプリの実行環境、Webの公開入口を段階ごとに確認する
- WebとAPIがそれぞれどのデータを扱えるかをIAMの定義から読み取る
- AWSにログインせずにテンプレートを検査し、MiniStackでもパラメーターを照合する

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)と[Day 21の完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day21)を参照してください。今回の[Day 22の完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day22)は、レビューとマージ後にタグを作成し、公開前にリンクを確認します。

## 1. 保存先と公開入口を別々に用意する

Infrastructure as Code（IaC）は、必要なインフラをファイルに記述して管理する方法です。今回は `infra/aws/template.yaml` をGitで管理します。CloudFormationを選んだ理由は、関連するリソースをスタックという単位でAWS側にまとめ、実際に更新する前に[変更セット](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)で作成・更新・削除の候補を確認できるからです。

Next.jsはログイン状態を見て画面を生成します。そこで、WebとPython APIをそれぞれLambdaで動かす設計にしました。Webには[Lambda Web Adapter](https://github.com/aws/aws-lambda-web-adapter)を使う予定です。

```mermaid
flowchart LR
    B["管理者のブラウザー"] -->|HTTPS| G["API Gateway HTTP API"]
    G --> W["Next.js / Web Lambda"]
    W --> S["DynamoDB / セッション"]
    W -->|同期呼び出し| A["FastAPI / API Lambda"]
    A --> C["Cognito / ログイン"]
    A --> D["DynamoDB / 商品と売上"]
    A --> F["S3 / 非公開CSV"]
    A --> K["Secrets Manager / カーソル署名鍵"]
```

関数を作るにはコンテナイメージが必要です。そのイメージを置くECRリポジトリも今回のテンプレートで用意します。一度にすべて作ろうとすると、初回はまだイメージがありません。そこで `Phase` というパラメーターを設けました。

| Phase | その段階で追加するもの | Webの公開URL |
| --- | --- | --- |
| `foundation` | DynamoDB、S3、Cognito、署名鍵、ECRなど | なし |
| `private` | WebとAPIのLambda、各実行ロール、ロググループ | なし |
| `public` | API GatewayとWebを呼び出すための設定 | あり |

テンプレートから条件を抜き出します。

```yaml
Parameters:
  Phase:
    Type: String
    Default: foundation
    AllowedValues: [foundation, private, public]

Conditions:
  RunApp: {Fn::Not: [{Fn::Equals: [{Ref: Phase}, foundation]}]}
  PublishWeb: {Fn::Equals: [{Ref: Phase}, public]}
```

関数には `Condition: RunApp`、HTTP APIには `Condition: PublishWeb` を指定しています。何も指定しなければ保存先などを用意する段階で止まります。関数を作る段階ではWebとAPIの両方に `sha256:` から始まるイメージダイジェストを要求し、配備するイメージを特定します。

東京リージョンで、検証用なら `sales-manager-dev`、別の試験用なら `sales-manager-stage` とスタックを分けます。環境ごとにテーブルやバケットが分かれ、MiniStackのデータも自動では移りません。ここでの `private` はWebとAPIに公開URLがない状態を指します。Cognitoなどのサービスには固有の接続先があります。

## 2. CSVをダウンロードするときの権限を追う

CSVのダウンロードを例にすると、どこでどの権限が必要かが分かります。

1. WebがCookieからセッションを確認し、同じスタックのAPI関数を呼び出します。
2. APIが利用者と店舗を確認し、DynamoDBで売上データやCSVの出力記録を参照します。
3. APIがS3から対象のCSVを取得し、Webを通じてブラウザーへ返します。

Webの実行ロールには、セッション用テーブルの操作と特定のAPI関数の呼び出し、ログ出力を許可します。S3の読み取り権限はAPIだけに付けます。次はAPIの実行ロールに含めたCSV用の設定です。

```yaml
- Sid: ExportCsv
  Effect: Allow
  Action: ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"]
  Resource: {Fn::Sub: "${Exports.Arn}/exports/demo/*"}
```

対象は検証店舗 `demo` のCSVに絞りました。バケットのパブリックアクセスはブロックします。DynamoDBの業務データも `STORE#demo#` で始まるキーに絞ります。書き込みは[トランザクション内の操作ごとに権限を設定](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html)しています。

ログイン画面へ到達できるようにHTTP APIのルート認証は `NONE` としています。公開前には、アプリ側でログイン、権限、書き込み元のチェックが動くことを必ず確認します。PythonのAPI関数を直接公開する経路は設けていません。

## 3. ターミナルでテンプレートを検査する

公式資料と採用バージョンは2026年12月16日に確認しました。手元はmacOS arm64、Python 3.14.9、uv 0.13.6、[cfn-lint](https://github.com/aws-cloudformation/cfn-lint) 1.63.0、MiniStack 1.5.33です。

[開発環境の準備](https://github.com/hirolisberger/sales-manager-dashboard/blob/day02/docs/DEVELOPMENT.md)を済ませ、Day 22のファイルがある `sales-manager-dashboard/` で実行します。すべてターミナルCで、上から1行ずつ実行できます。FastAPIとNext.jsの手動起動、AWSの認証情報は不要です。

```sh
export UV_CACHE_DIR="$PWD/.cache/uv"
.tools/uv/bin/uv sync --project infra/aws --locked
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv run --project infra/aws --locked --offline cfn-lint -r ap-northeast-1 -t infra/aws/template.yaml
```

初回の同期ではパッケージをダウンロードします。検査ツールは `infra/aws` の仮想環境に分けています。最後のコマンドは東京向けの設定を検査します。手元では出力がなく、終了コードは0でした。

続いて、段階ごとのリソースの差分を表示し、意図した範囲に収まっているかをテストします。

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day22_infra.py
.tools/uv/bin/uv run --project apps/api --locked pytest scripts/test_day22_infra.py -q
```

## 4. 公開を取り消すと何が消えるか

最初のコマンドが返したJSONから、リソース数をまとめました。テストは23件成功しました。

| 比較 | 追加 | 変更 | 削除 | 合計 |
| --- | --- | --- | --- | --- |
| 空の状態 → foundation | 10 | 0 | 0 | 10 |
| foundation → private | 6 | 0 | 0 | 16 |
| private → public | 5 | 1 | 0 | 21 |
| public → private | 0 | 1 | 5 | 16 |

最後の比較は次のように出力されます。

```json
{
  "add": [],
  "modify": ["WebFunction"],
  "remove": ["AllowWebInvoke", "FrontDoor", "WebIntegration", "WebRoute", "WebStage"],
  "total": 16
}
```

削除候補の5件は、HTTP API本体と、Webへの統合、ルート、呼び出し許可、ステージです。Web関数は書き込み元として許可するURLが変わります。冒頭で心配した売上テーブル `Sales` とCSVバケット `Exports` は削除候補に入っていません。

このスクリプトは今回使った条件式を評価し、同じ仮のイメージを使ってテンプレート内のリソースを比較します。実際のアカウントの状態、リソースの置換、権限不足までは分かりません。AWSへ反映する前には、対象スタックの変更セットを別途確認します。

## 5. MiniStackでパラメーターを確認する

Dockerが動いている状態で実行します。すでに同じMiniStackが起動中なら2行目からで構いません。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day22_infra.py --ministack
```

`healthy` を確認し、最後に `"ministack": "validated_parameters_and_iam_capability"` と表示されました。接続先は手元の `127.0.0.1:4566` です。`ValidateTemplate` の応答から、パラメーター3件の既定値と `CAPABILITY_IAM` を照合しました。ローカルにも実AWSにもスタックは作成していません。

Day 21のGitHub Actionsにも、この検査とオフラインでの比較を追加しました。CIからAWSへ配備する処理はありません。

## 6. 費用と後片付けを先に考える

東京で1か月、Webを1万回、APIを5千回、各0.5秒動かし、ECRに1 GB、S3に0.1 GBを保存する例では、署名鍵1件、DynamoDB、ログなどを含めて約0.85米ドルと試算しました。[AWSの地域別料金表](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api-fetching-price-list-files-manually.html)を使い、計算の内訳は `docs/AWS_INFRASTRUCTURE.md` に載せています。税、データ転送量などは除き、無料枠やクレジットを差し引く前の概算です。利用量に応じて請求は増えるので、検証前に予算通知も準備します。

Webの公開を止めても、[Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/)の鍵や保存データには料金が発生し得ます。さらにスタック自体を削除する場合にも注意点があります。

- 誤ってデータを消さないよう、通常のスタック削除時に売上テーブル、CSVバケット、ユーザープールを残す[保持設定](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)を選びました。残したデータのアクセス権と料金を確認します。
- ECR内のイメージは自動削除しません。必要なイメージを退避し、対象と許可を確認してリポジトリを空にしてから撤去します。

## つまずきやすい点と次回

ローカル版はログイン状態をNext.jsのプロセス内に保存しています。AWSで複数の関数実行環境に処理が分かれると、別の実行環境がそのセッションを参照できません。今回は共有先としてDynamoDBの `Sessions` を定義しました。期限を過ぎた行が[TTLで削除されるまでには時間がかかる](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)ため、アプリ側でも毎回期限を確認する必要があります。

Day 22では公開入口だけを外したときの差分を確認できました。アプリは引き続きローカル・テスト用です。Day 23ではコンテナの作成、共有セッション、HTTPS用Cookie、Cognitoの署名検証、関数間の呼び出しを扱います。AWSでの検証は対象、権限、費用、撤去方法を確認し、許可を得た範囲で進めます。
