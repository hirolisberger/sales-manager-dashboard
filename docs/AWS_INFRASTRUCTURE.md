# AWS検証環境の設計と運用

2026-12-16に東京（`ap-northeast-1`）向けの[CloudFormationテンプレート](../infra/aws/template.yaml)を作成した。対象は小規模店舗の管理者が架空データを使う検証環境。Day 22で行うのは定義とローカル検証まで。AWSのアカウント参照、変更セット作成、リソース作成、外部公開はいずれも未実施。

## どこで何を実行するか

Next.jsはログイン判定やサーバー側のページ生成、CSVの代理取得を担当する。静的ファイルを置くだけでは動かない。利用頻度が低い検証環境を想定し、常駐サーバーとロードバランサーを用意せず、HTTP APIと2つのLambda関数を使う。代わりにコールドスタート、実行時間と応答サイズの制約がある。

```mermaid
flowchart LR
  B["管理者のブラウザー"] -->|HTTPS| H["API Gateway HTTP API"]
  H --> W["Web Lambda / Next.js"]
  W --> S["DynamoDB / セッション"]
  W -->|IAMで同期Invoke| A["API Lambda / Python"]
  A --> C["Cognito / 管理者認証"]
  A --> T["DynamoDB / 売上・商品・履歴"]
  A --> D["S3 / 非公開CSV"]
  A --> K["Secrets Manager / カーソル署名鍵"]
```

- 管理者のブラウザーが接続するのはWebのHTTPSオリジン。独自ドメインは使わず、HTTP APIの既定URLと `$default` ステージを使う。CORSの全許可は設定しない。
- WebはNext.jsを[Lambda Web Adapter](https://github.com/aws/aws-lambda-web-adapter)経由で動かす設計。コンテナ内の8080で待ち受け、起動確認は `/login`。HTTP APIの[ペイロード形式2.0](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)を使う。
- Python関数には公開URLを付けない。Webのサーバー側からAWS SDKで特定の関数を同期呼び出しし、API側で認証と店舗の確認を行う。HTTP APIの統合先はWebだけ。API Gatewayのルートはログイン画面などのために `NONE` なので、アプリ側の認証・書き込み元検証が済むまで `public` を使わない。
- [HTTP APIの統合上限](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html)は30秒。設定はAPI 20秒、Web 27秒、統合29秒。複数呼び出しの累計時間や起動時間も含めて確認する。[Lambdaの同期呼び出し](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)の通常の上限は要求・応答各6 MB。現行のCSV上限2 MiBはBase64で約2.67 MiB。ヘッダー・JSONを含めた最大応答、ダウンロード後のハッシュ、年間集計が間に合うかは実環境で確認する。
- IaCにはAWS標準のCloudFormationを採用。手元のAWS CLI v2から変更セットを確認でき、スタック状態はAWS側で管理する。個人PCに状態ファイルや鍵を配布しない。リポジトリには定義と検査を置く。手作業でのリソース調整はドリフトの原因になるため、復旧作業を記録し定義へ反映する。

## 段階と環境の分離

AWSアカウント、リージョン、スタック名の組で環境を区切る。検証用の例は `sales-manager-dev`。別の試験用なら `sales-manager-stage` を別スタックにする。関数名の長さに合わせ、スタック名は英字から始まる英小文字・数字・ハイフンの短い名前を使う（最大60文字）。業務データを扱う環境は別アカウントで設計を再確認する。MiniStackのテーブル・利用者・ダミー資格情報は移さない。

| Phase | 追加するリソース | 変更 | 合計 |
| --- | --- | --- | --- |
| `foundation`（既定） | DynamoDB 2、S3とポリシー、Cognito 3、署名鍵、ECR 2 | 空の状態から作成 | 10 |
| `private` | 関数2、実行ロール2、ロググループ2 | イメージ2本の指定が必須。Webへの公開経路なし | 16 |
| `public` | HTTP API、統合、ルート、呼び出し許可、ステージ | 既存Web関数の `PUBLIC_ORIGIN` をHTTPSのURLへ変更 | 21 |

ここでの `private` はWeb・APIに公開入口を設けない構成を指す。VPC内への閉域化を意味しない。CognitoなどのAWSサービスのエンドポイントは引き続き存在する。環境ごとにECRを2本作り、[Lambda用のLinux x86_64イメージ](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html)を単一アーキテクチャで保存する。タグは変更不可。配備は `ApiDigest` と `WebDigest` に各リポジトリの実在する `sha256:` と64桁の小文字16進数を指定する。試験用の仮ダイジェストは転用しない。

## 実行時の権限

| 利用者 | 許可する操作 | 範囲 |
| --- | --- | --- |
| WebRole | GetItem、PutItem、DeleteItem | Sessionsテーブルだけ |
| WebRole | lambda:InvokeFunction | 同じスタックのApiFunctionだけ |
| ApiRole | GetItem、Query | Salesの `STORE#demo#` で始まるパーティション |
| ApiRole | PutItem、DeleteItem、ConditionCheckItem | 同じ範囲のTransactWriteItems内だけ |
| ApiRole | GetObject、PutObject、DeleteObject | Exportsの `exports/demo/*` だけ |
| ApiRole | GetSecretValue | 同じスタックのカーソル署名鍵だけ |
| 両ロール | CreateLogStream、PutLogEvents | 各自のロググループだけ。保持7日 |

[トランザクションのIAM評価](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html)に合わせて内部操作ごとに許可する。DynamoDBはPK/SK文字列、オンデマンド、業務テーブルはポイントインタイムリカバリを有効化する。S3は公開ブロック4項目、所有者強制、SSE-S3、非TLSのアクセス拒否を設定する。CSVの取得期限24時間と保管期間は別に管理し、[Day 24の運用手順](DAY24_OPERATIONS.md)に自動消去の案と適用条件を記載した。

CognitoはLite、管理者作成のみ。アプリクライアントは `USER_PASSWORD_AUTH` を利用し、管理者グループは `sales-demo-admins`、アクセストークンは15分。[InitiateAuth](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_InitiateAuth.html)はIAM許可で制御するAPIではない。管理者作成・グループ変更権限を実行ロールには渡さない。テンプレート内にユーザーや初期パスワードは置かない。

## 適用前に残るアプリ側の作業

以下はDay 22で決めた実装・検証項目。Day 23でLambda用のコンテナ、API呼び出しと共有セッションを実装した。ローカルで確認した範囲と実環境の未検証事項は[Day 23の記録](DAY23_REVIEW.md)を参照する。

1. APIのAWSモードでCloudFormationが発行したテーブル・バケット・プールを使用し、実行ロールの資格情報だけで接続する。ローカルURLやダミー鍵を拒否する。JWTの署名・発行元・client_id・期限・管理者グループを検証し、対象プールの固定HTTPS JWKSを使う。鍵の更新にも対応する。
2. WebからAPIへの転送をSDKの同期Invokeに対応させる。宛先と経路を固定し、アクセストークン、要求ID、再送キー、ETag、HTTPエラー、バイナリ応答を維持する。API関数内部でFastAPIへ変換する。HTTPの入力から呼び出す関数を選ばせない。
3. WebのセッションIDはハッシュにして `session_hash` に保存する。共有テーブルの `expires_at` はUnix秒。既存のミリ秒を変換し、15分またはトークン期限の早い方を毎回判定する。[TTL削除は遅れる](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)ため、期限切れなら行が残っていても拒否する。ログアウト時には削除する。
4. CookieにSecure・HttpOnly・SameSiteを設定し、書き込みのOriginは固定した `PUBLIC_ORIGIN` と完全一致させる。無効なオリジンでは拒否する。共有するカーソル署名鍵はAPIだけが取得し、用途別の鍵に分ける。
5. 初回利用者のパスワード変更や追加認証の扱い、ログイン試行制限、複数インスタンスにまたがるセッションとカーソル、ログの非開示を確認する。Lambdaイメージは読み取り専用ファイルシステムに対応させる。架空データで認証からCSVまでの受け入れ試験を行う。未確認のまま一般公開しない。

## 料金の目安

2026-12-16確認。東京で検証用スタックを1か月使用する例。USD、税別で、無料枠・クレジットを差し引かず、最初の有料単価を使用した。各行を丸める前の合計は **約0.85 USD/月**。利用量の仮定に基づく試算であり、請求額の保証や上限にはならない。

| 対象 | 仮定と計算（USD） | 月額の目安 |
| --- | --- | --- |
| [Lambda](https://aws.amazon.com/lambda/pricing/) | Web 1.5 GB × 0.5秒 × 1万回、API 1 GB × 0.5秒 × 5千回。計1万GB秒 × 0.0000166667 ＋ 1.5万回 × 0.0000002 | 0.1697 |
| [HTTP API](https://aws.amazon.com/api-gateway/pricing/) | 課金単位1万件 × 0.00000129 | 0.0129 |
| [DynamoDB](https://aws.amazon.com/dynamodb/pricing/on-demand/) | 読み取り10万単位 × 0.0000001425、書き込み1万単位 × 0.000000715、保存0.1 GB × 0.285、PITR 0.1 GB × 0.228 | 0.0727 |
| [S3](https://aws.amazon.com/s3/pricing/) | Standard 0.1 GB × 0.025、PUT 100回 × 0.0000047、GET 100回 × 0.00000037 | 0.0030 |
| [Cognito](https://aws.amazon.com/cognito/pricing/) | Liteの直接ログイン1 MAU × 0.0055 | 0.0055 |
| [ECR](https://aws.amazon.com/ecr/pricing/) | 非公開イメージ合計1 GB × 0.10 | 0.1000 |
| [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) | 鍵1件 × 0.40、取得1,000回 × 0.000005 | 0.4050 |
| [CloudWatch Logs](https://aws.amazon.com/cloudwatch/pricing/) | 取り込み0.1 GB × 0.76、保存0.03 GB月 × 0.033 | 0.0770 |

地域別単価は[AWS Price Listの料金ファイル](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api-fetching-price-list-files-manually.html)で確認した。例として[東京のLambda料金表](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/ap-northeast-1/index.json)を参照できる。料金表の `current` は更新される。転送量、追加バックアップ、追加環境、スキャンやアラームなどの別料金は含めていない。通信量や不正なアクセスが増えると費用も変わる。公開前に予算通知を設定し、実際の料金表と見積もりを再確認する。公開しなくても鍵や保存量には料金が発生し得る。

## 変更セットと配備用権限

[事前準備](AWS_PREPARATION.md)のあと、権限を分離する。実アカウントのARNやポリシーは未検証。以下は許可範囲を設計するための一覧で、管理者権限を一括付与しない。

- 確認担当は対象スタックの `DescribeStacks`、`DescribeStackEvents`、`ListStackResources`、`DescribeChangeSet`、`GetTemplate`。計画作成時だけ `CreateChangeSet` と `DeleteChangeSet` を追加する。変更セット作成もAWSへの書き込みとなる。
- 反映担当は別途承認後に `ExecuteChangeSet`。撤去の際だけ `DeleteStack`。CloudFormationへ渡す `iam:PassRole` は専用サービスロールと `cloudformation.amazonaws.com` に限定する。
- CloudFormationの専用ロールには、定義したDynamoDB・S3・Cognito・Secrets Manager・ECR・Lambda・Logs・HTTP APIとIAMロールの作成、設定確認、更新、タグ管理、ロールバックと削除に必要な操作を付ける。ECRのポリシー取得・設定とイメージ読み取りを含む。IAMの操作はスタック専用パスに絞り、Lambdaに渡せるのは対応する2ロールだけにする。[サービスロールの利用範囲](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)と[PassRole](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)を確認する。スタック更新者の権限が強くなりすぎないようにする。
- イメージ登録担当はECRへの認証と対象2リポジトリへのアップロード・ダイジェスト確認のみ。管理者ユーザーの作成・所属変更は別の運用担当で行う。

Day 23で対象アカウントと東京リージョン、スタック名、費用、保持対象、必要権限を照合し、**変更セットの作成許可を得てから** [create-change-set](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html)を使う。初回はCREATEと `Phase=foundation`、以降はUPDATE。`Phase` は値を選択する条件で、順序を強制する機能はない。変更セットごとに直前の段階とイメージを確認する。自動命名のIAMロールを含むので `CAPABILITY_IAM` を確認する。作成後に[describe-change-set](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-change-set.html)で追加・変更・削除・置換、IAMと公開範囲を確認する。予想外の変更や削除があれば実行を中止する。承認した変更セットだけを実行し、各段階で結果を確認する。[変更セットの制約](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)も参照する。

## 公開停止と撤去

1. 変更セットを実行していなければ、作成した変更セットとレビュー中の空スタックの有無を確認し、対象を照合して不要なものを破棄する。
2. 公開済みなら同じイメージダイジェストを指定して `private` に戻す差分を先に確認する。承認後に反映し、入口5件の削除、Webの設定変更、外部から到達できないことを確認する。既存のCognitoセッションや認証情報の無効化は別に行う。
3. 退避の要否を決め、作成したリソースの物理IDを非公開の台帳に控える。元のイメージを保管している間はダイジェスト指定で復旧できる。撤去する場合は `foundation` に戻して関数・ロール・ログを削除する。ログが必要なら先に退避する。
4. ECRは `EmptyOnDelete: false`。対象リポジトリ・イメージを確認し、削除の許可を得てから空にする。スタック削除の承認を得てCloudFormationから削除し、削除イベントを確認する。セッションと署名鍵は使い捨てであり、削除後に復旧できることを前提としない。
5. 売上テーブル、CSVバケット、ユーザープールは[RetainExceptOnCreate](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)と `UpdateReplacePolicy: Retain`。作成時ロールバックを除き通常の削除・置換で残る。バケットポリシーやCognitoのクライアント・グループは別リソースなので残らない。残したデータの保護を再確認し、不要な場合は所有者の承認を得て個別に削除する。バックアップ・PITRを含む残存課金を確認する。
