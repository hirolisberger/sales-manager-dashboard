# 【Day 23】MiniStackからAWSへ：Next.jsとFastAPIをLambdaに非公開で配備する

シリーズは **Next.js・Python・MiniStack・AWSで作る売上管理システム** です。2026年12月23日（日本時間）に公開予定です。

> 2026年12月21日、実AWSで動作を確認しました。初回はログインできても商品を登録できず、CSV出力にも失敗しました。APIを修正し、再公開後にCSV取り込みを含む7項目の動作を確認してから、Webを非公開に戻しました。

## はじめに

管理者がログインした直後、別のページを開くとログイン画面に戻ってしまう。ローカルでは動いていた売上管理システムを複数の実行環境で動かすと、こんな問題が起こり得ます。

これまではNext.jsのメモリーにログイン状態を保存していました。最初の処理を担当した環境にしか記録がなければ、次のリクエストを別の環境が受けたときにセッションを見つけられません。売上一覧の「次のページ」を確認するための署名鍵にも、同じ問題があります。

[Day 22の完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day22)では、CloudFormationで必要な保存先や関数を定義しました。今回は[売上管理システム](https://github.com/hirolisberger/sales-manager-dashboard)のアプリ側を変更します。

## この記事の到達点

- WebとPython APIの間で、認証、再送キー、CSVのバイト列を受け渡す
- セッションを複数の実行環境で共有し、期限切れを判定する
- Lambda向けの2つのイメージを作り、実AWSに接続せずに検証する
- 実AWSでAPIとWebを非公開のまま配備し、両関数の設定と3つの応答を確認する
- Webを一時公開して売上登録とCSVの入出力を試し、検証後に `private` へ戻す

## 1. WebからPythonをどう呼ぶか

ブラウザーからの接続先はWebの1か所にします。WebはAPI用Lambdaを同期呼び出しし、応答を受け取ってから画面を返します。

```text
管理者のブラウザー
  → API Gateway HTTP API
  → Lambda Web Adapter → Next.js
  → Lambda Invoke → Mangum → FastAPI
  → DynamoDB / S3 / Cognito
```

[Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter)はWeb側のリクエストをNext.jsへ渡します。Python側では[Mangum](https://mangum.fastapiexpert.com/adapter/)を使ってイベントをFastAPIのリクエストに変換します。

WebがAPIに送るイベントは[HTTP APIのペイロード形式2.0](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)に合わせます。Python用のAPI Gatewayは追加しません。サーバー側であらかじめ設定した関数に対し、[Invoke](https://docs.aws.amazon.com/lambda/latest/api/API_Invoke.html)を実行します。

ここで注意したのは、関数呼び出しとアプリの処理結果が別々に返る点です。たとえば売上の訂正では、次のように扱います。

| 確認するもの | Webが行う処理 |
| --- | --- |
| 呼び出し結果の `FunctionError` | 関数実行中の失敗として処理する |
| APIの `statusCode` が409 | 競合など、業務上のエラーを画面に返す |
| 更新前の版番号と再送キー | `If-Match` と `Idempotency-Key` をAPIへ渡す |
| CSVの `isBase64Encoded` | バイト列に戻し、BOM、サイズ、SHA-256を確認する |

ブラウザーのCookieはAPIへ転送しません。Webがセッションから取得したアクセストークンを使い、APIで署名、発行元、クライアント、期限、店舗の管理者グループを確認します。

## 2. ログイン状態と署名鍵を共有する

ブラウザーにはランダムなセッションIDを渡します。Web側ではそのSHA-256をキーに、DynamoDBの `Sessions` テーブルを参照します。ログアウトすると対応する行を削除します。

有効期限には単位の違いがあります。JavaScriptの `Date.now()` はミリ秒、[DynamoDBのTTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)はUnix秒です。そこで、アクセストークンの期限とログインから15分後の早い方を選び、秒へ変換します。

```ts
const now = Date.now();
const expiry = Math.floor(Math.min(value.expiresAt, now + 900000) / 1000);
```

期限が過ぎてもTTLで行が消えるまでには時間がかかります。行を読み取れた場合も、期限が過ぎていればログイン済みとして扱いません。

AWS向けのCookieにはSecure、HttpOnly、SameSite=Strictを設定します。書き込み時は、あらかじめ設定したHTTPSの公開元とHost・Originを照合します。公開元が未設定の段階では書き込みを拒否します。ローカルのHTTP用設定はこれまでどおりループバックに限定します。

APIではSecrets Managerから取得する共通の鍵から、商品一覧、売上一覧、変更履歴それぞれの署名鍵を作ります。同じ店舗のデータを扱うAPIが複数起動しても、同じ用途なら同じ鍵で次ページのカーソルを検証できます。鍵の更新後は古いカーソルを使えなくなる場合があります。

## 3. 手元で関数間の受け渡しを確認する

2026年12月18日に公式資料と使用バージョンを確認しました。手元はmacOS arm64、Node.js 24.22.2、Next.js 16.4.6、Python 3.14.9、uv 0.13.6、MiniStack 1.5.33です。Mangum 0.22.0、AWS SDK for JavaScriptのDynamoDB・Lambdaクライアント各3.1193.0、Lambda Web Adapter 1.1.0を使いました。

[開発環境の準備](https://github.com/hirolisberger/sales-manager-dashboard/blob/day02/docs/DEVELOPMENT.md)を終え、Day 23のファイルがある `sales-manager-dashboard/` で実行します。Docker Desktopを起動し、ターミナルCで上から1行ずつ実行します。依存を入れ直す前に、手動のNext.jsサーバーは停止しておきます。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
export npm_config_cache="$PWD/.cache/npm"
export NEXT_TELEMETRY_DISABLED=1
.tools/uv/bin/uv sync --project apps/api --locked
npm --prefix apps/web ci
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day23_lambda.py
```

この試験では、AWS SDKから実際の関数へ送る箇所をローカルのパイプに置き換えました。Webのイベント生成、Pythonでの読み取り、業務処理、応答の復元を確認できます。実行結果の抜粋です。

```json
{
  "status": "passed",
  "real_aws": false,
  "shared_session_create_read_delete": true,
  "real_ministack": true,
  "invoke": "local pipe",
  "check_count": 8
}
```

セッションは、1つ目のクライアントで作成し、2つ目で参照・削除した後に1つ目からも取得できないことを確認しました。業務処理では売上合計が登録時2,640円、訂正後2,090円、取消後1,430円になりました。ダウンロードしたCSVは有効な3明細で合計1,430円です。

## 4. Lambda向けイメージを起動する

CloudFormationの設定は `x86_64` です。Apple Siliconの端末からも `linux/amd64` を明示します。[Lambdaのコンテナ要件](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html)に合わせ、単一のアーキテクチャでビルドします。

```sh
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -t sales-manager-api:day23 -f infra/aws/api.Dockerfile apps/api
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -t sales-manager-web:day23 -f infra/aws/web.Dockerfile apps/web
bash scripts/verify_day23_images.sh
```

APIは[Python 3.14用のLambdaベースイメージ](https://docs.aws.amazon.com/lambda/latest/dg/python-image.html)を使います。WebはNext.jsのstandalone出力に、静的ファイルとCSVひな型を加えています。Dockerのビルドに渡すファイルを限定し、手元の `.env` や認証ファイルを含めません。

起動試験はネットワークを外し、コンテナのファイルシステムを読み取り専用にして実行しました。初回はログイン画面で `Invalid AWS runtime` が出ました。Cookieのない初回アクセスでも、セッション保存先の初期化が走っていたためです。Cookieがなければ先に未ログインを返すように変更し、再ビルド後に次の結果を確認しました。

```text
API image OK: isolated health and missing deployment rejected
Web image OK: login, static CSV and blocked cross-origin login
```

Webの拒否試験では、許可されたOriginを持たないログイン要求を403で拒否しました。APIの試験にはテスト用の設定を使っています。実際のLambdaでの起動時間や実行ロールの権限はこの試験の範囲外です。

## 5. AWSで確認する項目

東京リージョンを選び、AWS CLIでブラウザーからログインしました。手元で [`aws sts get-caller-identity`](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html) を実行し、コンソールのアカウントIDと利用者を照合しました。このコマンドは権限がなくても成功するので、配備に必要な権限は別に確認します。

今回の設計ではCloudFormationに[専用のサービスロール](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)を渡します。初回の照会では、セッションの期限が切れていたため、再ログインしてから次の2つを確認しました。

| 照会した対象 | 実際の結果 | 分かったこと |
| --- | --- | --- |
| [CloudFormationのスタック](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stacks.html) | `ValidationError` と `does not exist` | 東京リージョンで指定した名前のスタックは見つからなかった |
| [IAMのサービスロール](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetRole.html) | `NoSuchEntity` | 指定した名前のロールは見つからなかった |

ここで変更セットの作成をいったん止めました。ロールを新しく用意する場合、まず信頼ポリシーでCloudFormationがロールを引き受けられるようにします。テーブルやバケットを作成できる範囲はアクセス許可ポリシーで決めます。さらに、操作する人には、そのロールをCloudFormationに渡すための `iam:PassRole` が必要です。

CloudFormationのテンプレートと信頼ポリシーは、どちらもYAMLで管理します。テンプレートはそのままCloudFormationに渡せます。一方、専用ロールを先に作る [IAMのCreateRole](https://docs.aws.amazon.com/IAM/latest/APIReference/API_CreateRole.html) はJSON文字列を受け取ります。そこで、`infra/aws/cloudformation-trust.yaml` をPyYAMLで読み、コマンドに渡すときだけJSONに変換する手順にしました。

### 変更セットが完成していても、ECRの送信先が取得できなかった

その後、サービスロールと初回の変更セットを準備しました。ECRへのログインは `Login Succeeded`。ところが `docker tag` で `None:day23-…` という名前が渡り、`invalid reference format` で止まりました。手元で確認した結果を整理します。

| 調べた対象 | 結果 | 分かったこと |
| --- | --- | --- |
| 変更セット | `CREATE_COMPLETE` / `AVAILABLE` | 変更計画を実行できる状態 |
| スタック | `REVIEW_IN_PROGRESS` | 初回の変更セットは実行待ち |
| スタックの出力キー | `null` | 送信先の `ApiRepository` と `WebRepository` がまだない |
| サービスロール | 管理・インラインポリシーともに0件 | このロールで各サービスを操作するための権限を準備する必要がある |

[新規スタックの変更セット](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html)を作った時点では、計画にあるリソースはまだ作られていません。今回は[スタックの出力](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/outputs-section-structure.html)を早く取得しすぎて、URIを入れる変数に `None` が入っていました。Dockerのエラーに小文字を使うように書かれていても、`None` を `none` に変えてはいけません。

初回のリソース用に用意したアクセス許可案を [IAM Access Analyzer](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html) で検査しました。指摘の一覧は `[]`（0件）でした。次に、検査した内容と一致することを確かめてから、専用ロールにインラインポリシーを付与しました。[ポリシー一覧](https://docs.aws.amazon.com/cli/latest/reference/iam/list-role-policies.html)に指定した名前があることを確認できました。この時点では、配備に必要な操作がすべて許可されるかは分かりませんでした。

実際の[変更セットの詳細](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-change-set.html)を手元のテンプレートと照合しました。DynamoDB 2件、S3 2件、Cognito 3件、Secrets Manager 1件、ECR 2件の計10件で、操作・論理ID・リソースの種類がすべて一致しました。

```text
foundation / CREATE_COMPLETE / AVAILABLE / 追加10件一致（未実行）
```

この `CREATE_COMPLETE` は変更計画ができたことを示します。ECRの送信先を取得するのは、変更セットを実行して**スタックの状態**が `CREATE_COMPLETE` になった後です。以前の `None` はシェル変数に残るので、2つの送信先を取り直し、アカウントやリージョンが違う場合はタグ付けの前に停止するようにしました。

### 10件の追加が一致しても、署名鍵の作成で拒否された

初回の変更セットを実行すると、ページ送りのカーソルに署名するための鍵 `CursorKey` を作るところで、`secretsmanager:CreateSecret` が `AccessDenied` になりました。スタックの状態は `ROLLBACK_COMPLETE` です。

[イベント](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html)には `CREATE_FAILED` が7件並びました。理由を調べると、残り6件は作成キャンセルでした。ロールバック後、リソース一覧の7件はすべて `DELETE_COMPLETE` でしたが、失敗したスタック自体は残っていました。ここでも、どの対象の状態を見ているかが重要でした。

実行ロールのポリシーには `CreateSecret` がありました。見落としたのは、どの名前のシークレットに対してその操作を許しているかです。

| 確認した項目 | 名前 |
| --- | --- |
| ポリシーで許可した名前のパターン | `sales-manager-dev-CursorKey-*` |
| 実際に作成しようとした名前の例（末尾は仮名） | `CursorKey-example` |
| 修正後の名前 | `sales-manager-dev-CursorKey-signing` |

スタック名が自動で付くと想定していましたが、実際の名前には付いていませんでした。そこで、ポリシーの対象を広げず、[シークレットの名前](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-secretsmanager-secret.html)をテンプレートで指定しました。

```yaml
CursorKey:
  Type: AWS::SecretsManager::Secret
  Properties:
    Name: {Fn::Sub: "${AWS::StackName}-CursorKey-signing"}
    GenerateSecretString:
      PasswordLength: 64
      ExcludePunctuation: true
```

[Secrets ManagerがARNの末尾に付ける6文字](https://docs.aws.amazon.com/secretsmanager/latest/userguide/auth-and-access_iam-policies.html)を含めても、修正後の名前が既存ポリシーの対象になることをローカルで確認しました。鍵の値は引き続きSecrets Managerが生成します。

当初の照合は、件数・操作・論理ID・種類を確認するものでした。名前を指定し忘れても、その4点は変わりません。そこで、名前とIAMポリシーの対応をテストし、実行前には [GetTemplate](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/get-template.html) で取得した変更セットのテンプレートも手元のファイルと比較するようにしました。修正前のテンプレートを渡すと停止することを模擬応答で確認しました。

### 変更セットをCLIで確認してから反映する

ロールバック後に残った旧スタックを削除しました。専用ロールとポリシーは次の作成時にも使います。初回はコンソールで変更セットを実行しましたが、同じ操作をターミナルで完結できるように手順を整えました。

1. [create-change-set](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html) で `--query Id --output text` を指定し、返された変更セットの一意なIDをシェル変数に保存する。
2. `wait change-set-create-complete` で計画の作成を待つ。`describe-change-set` と `get-template` で内容を照合し、追加予定の10件をターミナルで確認する。
3. 反映を決めたら、確認したIDを [execute-change-set](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html) に渡す。初回は `wait stack-create-complete`、既存スタックの更新時は `wait stack-update-complete` で完了を待つ。

作成と実行は別のコマンドに分けました。作り直した計画を誤って実行しないよう、初回の実行直前にも同じIDかどうかを照合します。ここまでのCLI手順は模擬応答で試し、確認後にIDが変わった場合に実行を止められることを確認しました。

### スタックの作成完了を確認する

シークレット名を修正して再作成した後、東京リージョンでスタックの状態と出力キーを確認しました。`--query` で取得する項目を絞り、リポジトリのURIやユーザープールIDの値は表示しません。

```sh
aws cloudformation describe-stacks \
  --stack-name sales-manager-dev --region ap-northeast-1 \
  --query 'Stacks[0].{Status:StackStatus,Keys:Outputs[].OutputKey}' --output json
```

```json
{
  "Status": "CREATE_COMPLETE",
  "Keys": ["UserPoolId", "ApiRepository", "WebRepository"]
}
```

最初の `REVIEW_IN_PROGRESS` のときは `Keys` が `null` でした。今度はスタックが `CREATE_COMPLETE` になり、APIとWebの送信先を取得できる状態になりました。

続けて [list-change-sets](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-change-sets.html) を実行すると、結果は `[]` でした。このコマンドはアクティブな変更セットを一覧にするため、スタックの作成に成功していても空になることがあります。基盤の作成結果は [describe-stacks](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stacks.html) の状態と出力で判断しました。

### 変更セットの作成コマンドが無言で終わったら

`update_id=$(aws cloudformation create-change-set …)` では、返り値がシェル変数に入ります。途中のロール確認で処理が止まった場合も、何も表示されないことがあります。そこで、同じターミナルで `update_id` があれば [describe-change-set](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-change-set.html) でその計画を照会し、空なら一覧で作成状況を調べます。

基盤から `private` への変更で期待するのは、Lambda関数、実行ロール、ロググループの各2件、計6件の追加です。ここで気を付けたいのが [CAPABILITY_IAM](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html) の意味です。IAMリソースが含まれることを確認する指定で、CloudFormationが使うロールの権限は増えません。初回の基盤用ポリシーにはこの6件を作る権限がないため、計画の確認と実行権限の確認を分けました。

### 非公開の変更セットで何を確認したか

実際に `private` の変更セットを照会すると、状態は `CREATE_COMPLETE` / `AVAILABLE` でした。追加は `ApiFunction`、`WebFunction`、`ApiRole`、`WebRole`、`ApiLogs`、`WebLogs` の6件で、変更や削除はありません。提出したテンプレートも手元のファイルと一致しました。

イメージは、基盤スタックが出力したAPI用とWeb用のリポジトリで、対象タグが指すダイジェストを取り直しました。どちらも変更セットに指定した値と一致しました。これで「どのイメージを配備する予定か」を確認できました。

関数を作るCloudFormationのサービスロールには、[ECRからイメージを取得する権限](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html)も必要です。初回の権限に追加する案では取得先をこの2リポジトリに限定し、[実行ロールを渡す先](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)もLambdaだけに絞りました。専用のパスと名前に一致するロールのインラインポリシーを変更できるため、誰がこのスタックを更新できるかも確認します。

[IAM Access Analyzerの静的検査](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html)は `[]` で指摘0件でした。続けて専用のCloudFormationサービスロールに追加ポリシーを登録し、ポリシー名の一覧に含まれることを確認しました。

### 非公開の6件を反映する前に、公開の計画を作るとどうなるか

ここで `public` の変更セットを作ったところ、追加が11件ありました。API Gatewayなど公開用の5件に加えて、非公開の計画で確認したはずのLambda関数・実行ロール・ロググループも含まれていました。

すぐに実行せず、`describe-stacks` で確認すると、スタックは `CREATE_COMPLETE` で `Phase` は `foundation` のまま。出力に `WebOrigin` はありませんでした。作成した2件の変更セットはどちらも `AVAILABLE` です。

変更セットはそれぞれ現在のスタックを基準に作られます。先に作った計画を前提に次の計画が積み重なるわけではありません。[UsePreviousValue](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_Parameter.html) で参照する値も、現在のスタックで使っている値です。

そこで、リポジトリの `docs/DAY23_AWS.md` の手順4に非公開配備専用の照合と実行をまとめました。`private-` から始まる実行待ちの候補が1件に絞れた場合に、テンプレート、イメージ、登録済みの追加ポリシー、追加6件を照合します。実行直前に同じIDを再確認します。公開用の手順には、先に `private` への更新が完了しているかを確認する処理も加えました。

実際に照合すると、実行待ちの2件から対象を1件に絞り込めました。追加6件、ECRのイメージ、テンプレート、登録済みの追加ポリシー本文がすべて一致しました。この時点のスタックはまだ `foundation` です。

### 非公開の6件を反映した結果

同じIDを再照合してから `private` の変更セットを実行しました。最初に「未実行」と表示されたのは、実行直前の照合結果です。その後、[スタックの更新完了を待って](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/stack-update-complete.html)確認した結果がこちらです。

```json
{
  "Status": "UPDATE_COMPLETE",
  "Phase": ["private"],
  "Keys": ["UserPoolId", "ApiRepository", "WebRepository"]
}
```

基盤だけのときと出力キーは同じです。今回の手掛かりは `Phase` が `private` に変わったことです。公開時にだけ出力する `WebOrigin` はありません。[変更セットの実行時に同じスタックのほかの計画は削除される](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html)ので、公開時にはその時点のスタックを基準に計画を作り直します。

続いて、[GetFunction](https://docs.aws.amazon.com/cli/latest/reference/lambda/get-function.html) でAPIとWebを照会しました。どちらも `Active` / `Successful` で、配備されたイメージのURIとダイジェストがスタックの指定と一致しました。実行ロールのパスと名前の接頭辞も確認し、[関数URL](https://docs.aws.amazon.com/cli/latest/reference/lambda/list-function-url-configs.html) は両方とも0件でした。

### 非公開のまま応答を確かめる

`docs/DAY23_AWS.md` の手順1で検証先を照合し、`account` と `stack` を設定したターミナルを使います。対象は東京リージョンの `sales-manager-dev` です。リポジトリのルートから、検証を許可した環境だけで以下を実行します。設定の照会だけなら `--invoke` を外します。付けると認証情報やCookieを含まないテストイベントで、APIを2回、Webを1回呼び出します。関数実行やログの費用が発生する場合があります。

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
DAY23_ACCOUNT="$account" python3 scripts/day23_check_lambda.py --invoke
```

[Lambdaの同期呼び出し](https://docs.aws.amazon.com/cli/latest/reference/lambda/invoke.html) 自体が成功しても、アプリが返したステータスは別に確認します。東京リージョンで実行した結果は次のとおりです。

```text
api GET /health 200 OK
api GET /products 401 OK
web GET /login 200 OK
```

真ん中の401も期待どおりです。認証情報を付けずに商品一覧を要求すると、APIは `UNAUTHENTICATED` を返しました。Webは「管理者ログイン」を含むHTMLを返しました。ここまでで確認できたのはログイン画面の応答までです。

### ログインの検証に備える

このアプリには、Cognitoが初回ログイン時に要求するパスワード変更画面がありません。そこで、検証用に新しく作ったユーザーだけに、管理者が[初回変更不要のパスワードを設定](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-set-user-password.html)する手順を用意しました。有効かつ `CONFIRMED` と確認できたら、アプリの店舗管理者グループ `sales-demo-admins` に追加します。

作成前にAWS CLIでスタックのユーザープールを調べると、`sales-demo-admins` はすでにあり、プール内のユーザーは0人でした。CloudFormationでグループを用意しても、ログインに使うアカウントは別途作る必要があります。

`scripts/day23_cognito.py` は引数なしで実行すると、非公開の配備設定、グループ名、プール全体の人数を確認します。初回作成には `--create` を明示し、パスワードは端末の非表示プロンプトから入力します。既存ユーザーが見つかると作成を中止します。

### 手動で成功したグループ照会がスクリプトで失敗した理由

初回の実行では、ユーザー作成前に `cognito-idp get-group: AWS CLI error` で停止しました。手動で成功したときは[グループ名とプールID](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/get-group.html)を個別に指定し、スクリプトでは `--cli-input-json file:///dev/stdin` にまとめて渡していました。

標準入力に送るJSONを検査するだけのテストでは、この違いを見落としていました。そこでmacOSのAWS CLI 2.32.3を使い、架空の入力で接続先をローカルの模擬サーバーに限定して比べました。以前の渡し方は `Invalid JSON received` で終了し、サーバーが受け取ったリクエストは0件でした。

グループ照会を手動と同じ引数形式にそろえ、ユーザー名とパスワードはそれぞれ別のパイプから読み込むようにしました。これで値をコマンド引数に含めず、模擬サーバーで作成から所属確認までのリクエスト内容を確認できました。

### 実AWSでユーザーの状態を確認する

修正後、非公開のまま `scripts/day23_cognito.py --verify` で検証ユーザーを確認しました。ユーザー名は省いています。

```text
sales-demo-admins / ユーザー数 1
CONFIRMED / Enabled / sales-demo-admins OK
```

確認できたのはアカウントが有効で、アプリの管理者グループに所属していることです。ログイン後の画面やCookieの動作はHTTPS経由で別に確認します。

### 公開用の差分をもう一度確認する

非公開の配備を終えてから `public` の[変更セット](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)を作り直したところ、今度は次の6件になりました。

| 操作 | 論理ID | 内容 |
| --- | --- | --- |
| 追加 | `FrontDoor`、`WebIntegration`、`WebRoute`、`WebStage` | API GatewayからWebへリクエストを渡す |
| 追加 | `AllowWebInvoke` | 今回のAPI GatewayからWeb関数を呼び出せるようにする |
| 変更 | `WebFunction` | `PUBLIC_ORIGIN` を公開用に切り替える。関数の置換はなし |

今回は `CREATE_COMPLETE` / `AVAILABLE` です。これは計画ができて実行を待っている状態です。先に見た11件の計画との違いは、非公開の段階ですでに作った6件が追加対象から外れ、そのうちWeb関数の設定だけが更新対象に変わったことです。

ここで[CloudFormationのサービスロール](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)を見直しました。基盤と非公開配備に使った2件のポリシーには、API Gatewayを作成する権限がありません。公開時に必要な設定変更と、検証後に入口を削除するための権限を別のYAMLにまとめました。API IDは作成時に決まるため、一部の操作にはワイルドカードが残ります。今回の検証用アカウントでは、東京の既存のHTTP APIとWebSocket APIが合わせて0件であることも確認しました。

公開用のポリシーの初版を[IAM Access Analyzer](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html)で検査した結果は `[]`（指摘0件）でした。検査の後で `SalesManagerWeb` を専用ロールに追加し、登録したポリシーの内容と検査した案が一致することを確認しました。

```text
private → public / 追加5件・変更1件・置換なし / 公開用ポリシー一致（未実行）
```

「未実行」はCloudFormationの変更セットの状態です。ロールへの権限付与は済んでいます。Webの公開は[変更セットを実行](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html)し、スタックの更新結果を確認する段階で行います。

### 認証のエラーが出たら、まずスタックを照会する

公開の手順を進めたときに、AWS CLIで `CreateOAuth2Token` の `ValidationException` が出ました。これは[AWS Sign-Inのトークン交換](https://docs.aws.amazon.com/signin/latest/APIReference/API_dataplane-signin_CreateOAuth2Token.html)で起きたエラーです。このメッセージだけで有効期限切れと断定はできません。

公開手順には、変更セットの照合、実行、更新完了の待機という複数のCLI呼び出しがあります。CloudFormationが更新を受け付けた後で待機中の認証に失敗した場合、ターミナルで処理が止まっても更新は進み得ます。そこで、再ログイン後は `describe-stacks` でステータス、`Phase`、`WebOrigin` の有無を調べてから再開位置を決めるようにしました。

今回の照会結果は `UPDATE_COMPLETE` でした。これだけを見ると公開に成功したように見えますが、`Phase` は `private` で、出力に `WebOrigin` はありません。確認できたのは非公開の構成です。続いて `day23_review_web` で同じ変更セットを照会すると、追加5件・変更1件・置換なしで実行待ちでした。登録済みの公開用ポリシーも一致していたため、変更セットを作り直す必要はありませんでした。

### 更新要求の受理と公開完了を区別する

再照合後、今度は `execute-change-set` が成功しました。ところが、更新を待っていた `aws cloudformation wait stack-update-complete` は `UPDATE_ROLLBACK_COMPLETE` を検出して終了しました。CloudFormationが更新を受け付けた後、リソースの更新に失敗し、[更新前の構成に戻った](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html)という意味です。

前回の認証エラーでは変更セットが実行待ちでした。今回はすでに実行したため、[次の試行には新しい変更セットが必要](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets-execute.html)です。手順書に追加した `day23_diagnose_web` で、[直近のスタックイベント](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stack-events.html)と現在の状態を確認しました。

```text
UPDATE_ROLLBACK_COMPLETE / private / WebOrigin 0件
東京のAPI Gateway v2 0件
WebStage CREATE_FAILED apigateway:TagResource (stages) AccessDenied
```

### WebStage作成時に必要だったタグ付け権限

非公開に戻ったことを確認してから、拒否された操作を調べました。対象はCloudFormationの専用ロールで、権限が必要だったのはステージ作成時の `/apis/<API ID>/stages` です。東京リージョンで[CloudFormationのリソース定義](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-type.html)を取得し、作成処理が要求する権限を確認しました。

```sh
aws cloudformation describe-type --region ap-northeast-1 --type RESOURCE \
  --type-name AWS::ApiGatewayV2::Stage --query Schema --output text |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["handlers"]["create"]["permissions"])'
```

結果は `['apigateway:POST', 'apigateway:TagResource']` でした。初版のポリシーには後者が抜けていました。修正案では、東京の `arn:aws:apigateway:ap-northeast-1::/apis/*/stages` に対するタグ付けだけを追加しました。API IDは作成時に決まるため、検証中に同じリージョンで別のAPIを作ると、そのAPIのステージ作成にもこの権限が及びます。

ここで検査結果に食い違いがありました。修正案に対してAccess Analyzerが `ERROR / INVALID_ACTION` を返したのは、追加した `Statement[7].Action` の1件です。`cfn-lint` でもテスト用ロールに組み込むと `W3037` が出ました。[API Gatewayの権限一覧](https://docs.aws.amazon.com/service-authorization/latest/reference/list_apigatewayv2.html)とCloudFormationの作成権限を照らし合わせ、検査の指摘と実行時の拒否を別々に記録しました。その上で、登録済みのポリシーとの差分がタグ付けの1件だけであることを確認し、専用ロールの `SalesManagerWeb` を更新しました。IAMから読み直した内容は修正版と一致しました。この時点ではWebは非公開です。続いて新しい変更セットを作成し、追加5件・変更1件・置換なしで、修正版のポリシーとも一致することを確認しました。この変更セットを実行したところ、今回はステージを作成できました。

### 再配備後の確認

```text
Status  UPDATE_COMPLETE
Phase   public
Keys    UserPoolId, ApiRepository, WebOrigin, WebRepository
```

非公開配備のときも `Status` は `UPDATE_COMPLETE` でした。今回は `Phase` が `public` に変わり、出力キーに `WebOrigin` が加わりました。これでWebの公開に必要な構成ができました。ブラウザーで表示とログイン後の操作を確認しました。

この東京リージョンの検証環境では、タグ付けの許可を1件追加した後に更新が成功しました。静的検査の指摘は残っています。ほかの環境でも同じ権限が適切かを判断するには、失敗した操作と対象リソースを個別に確認する必要があります。

### ログインできても、商品を登録できなかった

ログイン前は左メニューが表示されず、ログインとログアウトも成功しました。ところが、商品を登録すると「保存結果を確認できませんでした」と表示され、CSVの操作にも失敗しました。

ここで区別したいのは、ログイン状態を保存するセッション用テーブルと、商品や売上を保存する業務用テーブルです。前者はWeb用Lambda、後者はAPI用Lambdaが使います。ログインに成功しても、API用Lambdaが商品を書き込めるかはまだ分かりません。

ローカルで、署名済みのテスト用管理者トークンを含むイベントをLambdaのハンドラーに渡しました。外部サービスの応答は模擬しています。商品登録と、対象売上が0件のCSV出力はどちらも503になりました。原因は、商品と売上のAPIに残っていた実行環境の判定です。

```python
# 修正前の判定
if settings.app_env not in {"local", "test"}:
    raise ApplicationError(503, "TEMPORARILY_UNAVAILABLE", ...)
```

この判定はDynamoDBのクライアントを作る前に走ります。CSV出力も売上を読み込むため、同じ箇所で止まります。売上が0件なら、本来は列名だけのCSVをダウンロードできます。

なぜ事前の試験を通過したのでしょうか。MiniStackでは `test` モードを使い、実AWSでの `GET /products` は未認証で401を確認していました。どちらも「AWSモードで認証を通過した後」の処理を試していませんでした。

そこで、管理者の認証と一緒に実行環境を確認するよう修正しました。AWSモードではLambdaの設定を照合して署名鍵を取得した場合に限り、業務APIを使えます。`APP_ENV=aws` を設定するだけでは利用できません。

| ローカルで模擬したLambdaへの要求 | 修正後の結果 |
| --- | --- |
| 管理者が商品を登録 | 201。商品、コードの重複防止、再送記録をまとめて書き込む要求を確認 |
| 売上0件でCSVを出力して取得 | 作成201、取得200。ファイルには見出しだけが入る |
| 未認証・別店舗の管理者 | それぞれ401・403。保存先にはアクセスしない |

[Lambdaのテスト](https://github.com/hirolisberger/sales-manager-dashboard/blob/day23/apps/api/tests/test_lambda_handler.py)のうち、追加した4件はリポジトリ直下から実行できます。Pythonの環境は前述のローカル検証と同じです。

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests/test_lambda_handler.py -k deployed -q
```

### 公開後の確認と停止

Day 22の少量利用の試算は約0.85米ドル/月でした。税・通信量などを除いた概算で、請求上限ではありません。基盤はDay 25の作業が終わるまで残し、Webは検証の間だけ公開し、最初の公開操作から約60分を目安に手動で閉じます。自動停止の設定はありません。

1. `WebOrigin` の末尾に `/login` を付けて開き、ログイン前に業務メニューが表示されないことを確認する。
2. HTTPSから管理者ログイン、商品登録、売上登録、訂正・取消、集計、CSVを確認する。
3. 検証が終わったら手動で `private` に戻して入口を閉じる。環境を撤去する場合は、スタック削除後にも残る売上テーブル、CSVバケット、ユーザープールと継続費用まで確認する。

### APIイメージの更新で3件の変更が表示された理由

修正版のAPIイメージをECRへ送信し、ダイジェストを照合しました。非公開のまま `ApiDigest` だけを変える計画を作ると、検査が「ApiFunctionの変更1件（置換なし）と一致しません」と表示して止まりました。変更セットの詳細は次のとおりです。

| 変更対象 | CloudFormationが評価する内容 |
| --- | --- |
| `ApiFunction` | `Code` が新しい `ApiDigest` を参照する |
| `WebFunction` | 環境変数と実行ロールで `ApiFunction.Arn` と `WebRole.Arn` を参照する |
| `WebRole` | APIを呼び出すポリシーで `ApiFunction.Arn` を参照する |

3件とも置換の予定はありませんでした。Web側の明細は全て `ResourceAttribute` かつ `Dynamic` で、属性の値を実行時に評価します。APIのイメージを差し替えるときに、その関数を参照している側も一覧に出たのです。[CloudFormationの変更明細](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html)

最初の検査では、直接変更するリソースの数とCloudFormationが表示する件数を同じと考えていました。そこで、配備中のテンプレートと変更セットを手元の定義と照合し、変更元と参照先まで検査するよう修正しました。Webのポリシーそのものを直接書き換える明細が混ざれば停止します。

### 修正版を再公開して確認したこと

初回の公開を終えた時点で、`UPDATE_COMPLETE / private`、`WebOrigin` なし、東京のAPI Gateway v2が0件であることを確認しました。次に、修正版APIの変更セットを再検査し、API関数の更新に必要な一時ポリシーをCloudFormationの専用ロールに追加してから、修正版を配備しました。APIとWebは両方とも `Active / Successful` で、配備されたAPIイメージのダイジェストも一致しました。更新用の一時ポリシーを解除し、登録一覧にその名前が残っていないことも確認しました。

修正版を再公開し、ブラウザーからログインして商品一覧を開き、商品と売上を登録しました。売上集計とCSV出力も成功し、初回に失敗した2つの操作が通ることを確認できました。

続いて、実AWSで売上CSVの取り込みも完了しました。取り込みには取込元の売上IDが必要です。「CSV取り込み」画面からダウンロードできる5列のテンプレートを使う場合は、商品コードを登録済みの有効なコードに合わせてから「CSVを検証」を押します。「確認して一括登録」を押すまで売上は保存されません。

### 売上データを残してWebの公開を止める

再検証後はAPIとWebのイメージをそのまま使い、`Phase` を `public` から `private` に戻す変更セットを作りました。実行前に確認した差分は次の6件です。

| 操作 | 対象 | 目的 |
| --- | --- | --- |
| 削除4件 | `FrontDoor`、`WebIntegration`、`WebRoute`、`WebStage` | API Gatewayの公開経路を閉じる |
| 削除1件 | `AllowWebInvoke` | API GatewayからWeb用Lambdaを呼び出す許可を外す |
| 変更1件 | `WebFunction` | 公開時に使う環境変数 `PUBLIC_ORIGIN` を非公開時の値に戻す。関数の置換はなし |

変更セットを作った段階の `CREATE_COMPLETE` は、変更案ができたという意味です。実行して更新を待ち、スタックが `UPDATE_COMPLETE`、`Phase` が `private`、出力に `WebOrigin` がないところまで確認しました。

停止後は `day23_check_after_stop` で、スタックのリソース一覧と非公開時のテンプレートを照合しました。非公開時に残す16件が一致し、公開用の5件は残っていませんでした。API用とWeb用のLambdaにも関数URLはありません。

一方、停止直後の検証用Cognitoユーザーは有効なままで、CloudFormationの専用ロールには公開操作に使った `SalesManagerWeb` が残っていました。`private` への切り替えで閉じたのはWebへの経路です。検証ユーザーと配備用の権限は別に管理する必要があります。

## まとめ

MiniStackで確認した売上処理が、実AWSでは保存先に接続する前に止まりました。未認証のリクエストが401になることに加えて、ログインした管理者が商品を登録し、売上を集計してCSVを出力できるところまで試したことで、実行環境の判定ミスに気付けました。

今回の検証では、Day 25の作業完了までWebを非公開にし、スタックとデータを残します。Cognitoの検証ユーザーは有効のままにし、公開操作用の `SalesManagerWeb` も専用ロールに残します。API更新時だけ必要だった `SalesManagerApiUpdate` は解除しました。Day 25の作業完了時に、残した権限やデータの扱いと利用料金を確認します。
