# 【Day 23】MiniStackからAWSへ：Next.jsとFastAPIをLambdaで動かす準備

シリーズは **Next.js・Python・MiniStack・AWSで作る売上管理システム** です。2026年12月23日（日本時間）に公開予定です。

> 2026年12月18日時点の作業原稿です。ローカルのコンテナとMiniStackで確認した範囲を記載しています。実際のAWSへの配備とHTTPS経由の検証は未実施です。

## はじめに

管理者がログインした直後、別のページを開くとログイン画面に戻ってしまう。ローカルでは動いていた売上管理システムを複数の実行環境で動かすと、こんな問題が起こり得ます。

これまではNext.jsのメモリーにログイン状態を保存していました。最初の処理を担当した環境にしか記録がなければ、次のリクエストを別の環境が受けたときにセッションを見つけられません。売上一覧の「次のページ」を確認するための署名鍵にも、同じ問題があります。

[Day 22の完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day22)では、CloudFormationで必要な保存先や関数を定義しました。今回は[売上管理システム](https://github.com/hirolisberger/sales-manager-dashboard)のアプリ側を変更します。

## この記事の到達点

- WebとPython APIの間で、認証、再送キー、CSVのバイト列を受け渡す
- セッションを複数の実行環境で共有し、期限切れを判定する
- Lambda向けの2つのイメージを作り、実AWSに接続せずに検証する
- AWSでの確認が必要な項目と、公開を止める手順を整理する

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

ここから先は、実AWSの検証環境で確認する予定の手順です。東京リージョンを使い、Day 22の少量利用の試算は約0.85米ドル/月でした。税・通信量などを除いた概算で、請求上限ではありません。予算通知を準備し、アカウント、権限、利用期間、撤去方法を確認してから進めます。

1. `foundation` で保存先やECRなど10件の追加を[変更セット](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)で確認する。
2. 検証済みイメージをECRに送信し、ダイジェストを指定して `private` で関数など6件を追加する。APIの起動と未認証の拒否を確認する。
3. 公開の許可を得てから `public` で入口5件を追加し、Webの公開元を変更する。HTTPSから管理者ログイン、商品登録、売上登録、訂正・取消、集計、CSVを確認する。
4. 公開を終えるときは `private` に戻して入口を閉じる。環境を撤去する場合は、スタック削除後にも残る売上テーブル、CSVバケット、ユーザープールと継続費用まで確認する。

## まとめ

今回の手元のテストでは、実行環境が分かれてもセッションを共有できることと、関数間で売上の金額やCSVの内容を保てることを確認しました。配備の前にログイン画面の起動問題も見つけられました。

実AWSでのIAMの許可結果、Cognitoの実際の署名鍵、API Gateway経由のHostとCookie、HTTPS上の売上操作は未確認です。実環境での結果を得た時点で、この原稿に検証条件と結果を追記します。
