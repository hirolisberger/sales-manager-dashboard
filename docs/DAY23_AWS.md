# Day 23の実AWS検証手順

**2026-12-18時点で未実行。** [ローカル検証](DAY23_COMMANDS.md)だけならこのページのコマンドは不要。ここからは実アカウントに接続する。コマンド例のプロファイル名やロール名は仮の名前。ステップごとに対象と許可を確認し、まとめて実行しない。

## 最初に確認すること

| 項目 | 確認する内容 |
| --- | --- |
| 対象 | 業務用データがない検証専用アカウント。東京 `ap-northeast-1`、新規スタック例 `sales-manager-dev` |
| 認証 | AWS CLI v2の一時認証。プロファイル名の例は `sales-manager-dev`。ルートユーザーや長期キーの利用を避ける |
| 権限 | 変更セットを作成する利用者、専用のCloudFormationサービスロール、ECRへ送信する利用者、Cognito管理者の権限を確認する |
| 費用 | [Day 22の試算](AWS_INFRASTRUCTURE.md)は少量利用の例で約0.85米ドル/月。税・転送などは別。実額は利用量による。予算額と通知先を先に決める |
| 期間 | 検証終了時に入口を閉じる時刻、Day 24まで保持するか、撤去後に残すデータと担当者を決める |
| 許可 | 実環境の参照、変更セットの作成、各段階の反映、イメージ送信、検証ユーザー作成、インターネット公開、削除の範囲を確認する |

チャットには準備状況・認証方式・リージョン・予算の希望・検証後の方針だけを伝えればよい。アカウント番号・ARN・認証用URL・MFAコード・キー・パスワード・トークン・CLI出力全文は送らない。認証情報をリポジトリ、Dockerイメージ、CIに入れない。

## 1. ログインと対象確認

[AWS準備ガイド](AWS_PREPARATION.md)で認証方式を選ぶ。既存のIAM Identity Centerを使うなら設定済みのプロファイルで `aws sso login --profile sales-manager-dev`。単独の検証アカウントのIAMユーザー・ロールでブラウザーログインが使える場合は `aws login --profile sales-manager-dev`。**どちらか一方**を使う。ブラウザーでの操作は本人が行う。[AWS CLIのブラウザーログイン](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

実AWSの参照が許可されたら、リポジトリのルートから手元で確認する。下記は新しいターミナルで実行し、認証用の環境変数やMiniStack用の接続先が残っているターミナルは使わない。

```sh
export AWS_PROFILE=sales-manager-dev
export AWS_REGION=ap-northeast-1
export AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true
export AWS_PAGER=""
aws sts get-caller-identity --query '[Account,Arn]' --output table
```

AccountとArnをコンソールの検証先、利用ロールと手元で照合する。想定外のアカウント、ルートユーザー、認証切れなら中止する。[GetCallerIdentity](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html)は接続先の確認用で、配備の可否は判定できない。

## 2. 初回の変更セットを作成する

対象スタック名が未使用で、[配備用権限とサービスロール](AWS_INFRASTRUCTURE.md)が用意されていることを確認する。利用者には対象ロールへの制限付き `iam:PassRole` が必要。実行ロールにAdministratorAccessを渡さない。以降、例の `sales-manager-cfn-dev` は検証先で準備した実際のサービスロール名・パスに合わせる。

**ここからはAWSへの書き込み。** 初回の変更セット作成は実行前でもレビュー用スタックを作るため、その承認後に進める。以下は東京の検証アカウントに対する例。`sales-manager-dev` 以外を使う場合は事前に設計を見直す。

```sh
stack=sales-manager-dev
account=$(aws sts get-caller-identity --query Account --output text)
role="arn:aws:iam::$account:role/sales-manager-cfn-dev"
change="foundation-$(date -u +%Y%m%d%H%M%S)"
aws cloudformation create-change-set --stack-name "$stack" --change-set-name "$change" --change-set-type CREATE --role-arn "$role" --capabilities CAPABILITY_IAM --template-body file://infra/aws/template.yaml --parameters ParameterKey=Phase,ParameterValue=foundation
```

次の2行は各変更セットの確認に共通で使う。待機が失敗したらコンソールのステータス理由を確認して中止する。

```sh
aws cloudformation wait change-set-create-complete --stack-name "$stack" --change-set-name "$change"
aws cloudformation describe-change-set --stack-name "$stack" --change-set-name "$change" --query 'Changes[].ResourceChange.[Action,LogicalResourceId,Replacement]' --output table
```

初回は[テンプレート](../infra/aws/template.yaml)の保存先、認証、秘密情報、イメージ置き場など10件の追加を想定する。関数やWeb公開入口は作らない。既存資源の削除・置換、他環境への影響、想定外のIAM権限があれば実行しない。[変更セット作成の仕様](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html)

**反映の許可が出たときだけ** CloudFormationコンソールで対象アカウント、リージョン、スタック、変更セット名と差分を再照合し、その変更セットを実行する。初回の `CREATE_COMPLETE`、更新時の `UPDATE_COMPLETE` を確認する。ここから保存先や鍵などの料金が発生し得る。

## 3. ECRにイメージを登録する

[手元で検証した2イメージ](DAY23_COMMANDS.md)を使用する。スタックの出力 `ApiRepository`、`WebRepository` のアカウント・リージョンと、イメージの内容を照合する。リポジトリURIや認証結果は公開しない。

```sh
registry="$account.dkr.ecr.$AWS_REGION.amazonaws.com"
api_repo=$(aws cloudformation describe-stacks --stack-name "$stack" --query "Stacks[0].Outputs[?OutputKey=='ApiRepository'].OutputValue | [0]" --output text)
web_repo=$(aws cloudformation describe-stacks --stack-name "$stack" --query "Stacks[0].Outputs[?OutputKey=='WebRepository'].OutputValue | [0]" --output text)
tag="day23-$(git rev-parse --short=12 HEAD)"
```

両方の出力が `$registry/` で始まり、検証済みのコミットと一致することを目視確認する。未コミットの差分がある場合や同じタグを既に使っている場合は中止する。以下の送信例は、専用のECRへの送信が許可された場合だけ使う。Dockerの認証保管先はOSの資格情報ストアを設定しておく。[ECRの送信手順](https://docs.aws.amazon.com/AmazonECR/latest/userguide/docker-push-ecr-image.html)

```sh
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
docker tag sales-manager-api:day23 "$api_repo:$tag"
docker tag sales-manager-web:day23 "$web_repo:$tag"
docker push "$api_repo:$tag"
docker push "$web_repo:$tag"
```

`get-login-password` を単独で実行しない。送信後はダイジェストを以下で取得し、pushの結果と一致することを確認する。作業用に新しくログインした場合は使用後に `docker logout "$registry"` で終了する。他の作業で使用中のログインを解除しない。

```sh
api_digest=$(aws ecr describe-images --repository-name "${api_repo#*/}" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
web_digest=$(aws ecr describe-images --repository-name "${web_repo#*/}" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
```

## 4. 関数だけを追加する

関数とロール、ログの作成計画について許可を得て、以下で変更セットを作成する。ダイジェストは両方とも `sha256:` と64文字の小文字16進数であることを確認する。

```sh
change="private-$(date -u +%Y%m%d%H%M%S)"
aws cloudformation create-change-set --stack-name "$stack" --change-set-name "$change" --change-set-type UPDATE --role-arn "$role" --capabilities CAPABILITY_IAM --template-body file://infra/aws/template.yaml --parameters ParameterKey=Phase,ParameterValue=private ParameterKey=ApiDigest,ParameterValue="$api_digest" ParameterKey=WebDigest,ParameterValue="$web_digest"
```

手順2の確認コマンドで6件追加を確認する。承認された変更セットを実行後、両関数のActive状態とイメージを確認する。WebとAPIには関数URLを作らない。権限のある検証担当者だけがLambdaコンソールで次の架空イベントをAPI関数に送る。期待値は `statusCode` が200。401の確認には `path` を `/products` に変え、認証ヘッダーを付けずに送る。トークンやパスワードをテストイベントとして保存しない。

```json
{"version":"2.0","requestContext":{"http":{"method":"GET","path":"/health","sourceIp":"127.0.0.1"}},"headers":{},"rawQueryString":"","body":"","isBase64Encoded":false}
```

スタックが作ったユーザープールだけに、許可を得た管理者が検証ユーザーを作り、`sales-demo-admins` へ追加する。架空の利用者を使い、初回パスワード変更を完了して `CONFIRMED` を確認する。アプリは追加チャレンジを完了する画面を持たない。検証用のパスワードをコマンド引数やログに残さない。MFAなどの組織要件を解除しない。必要なチャレンジが未対応なら公開を保留する。[Cognitoのパスワードとユーザー状態](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-set-user-password.html)

## 5. 明示的な許可を受けてWebを公開する

この段階でインターネットからの接続が可能になる。予算通知、認証・拒否試験、公開終了時刻、対象を確認する。HTTP APIのルート認証は `NONE` で、アプリ側の権限確認が必須。ログイン要求の制限は各実行環境単位で、全体の試行数は保証しない。機密データを入れない。

```sh
change="public-$(date -u +%Y%m%d%H%M%S)"
aws cloudformation create-change-set --stack-name "$stack" --change-set-name "$change" --change-set-type UPDATE --role-arn "$role" --capabilities CAPABILITY_IAM --template-body file://infra/aws/template.yaml --parameters ParameterKey=Phase,ParameterValue=public ParameterKey=ApiDigest,UsePreviousValue=true ParameterKey=WebDigest,UsePreviousValue=true
```

手順2で入口5件の追加、WebFunctionの公開元変更を確認し、反映許可後に実行する。出力 `WebOrigin` のHTTPS URLを手元で開く。次の結果を個別に記録する。

- ログイン前にメニューが見えず、保護画面への直接アクセスが拒否される。別オリジンからの書き込みも拒否される。CORSの全許可は設定しない。
- 管理者でログインし、CookieにSecure、HttpOnly、SameSite=Strictが付く。対象外のユーザーを拒否する。ログアウト後は再アクセスできない。
- 架空のコーヒー550円と紅茶330円を登録し、各2個と1個で合計1,430円、コーヒーを1個に訂正して880円、取消後に集計対象外となることを確認する。取消前はCSVの行数と金額も確認する。
- 認証情報がログに出ていないこと、APIの直接公開経路がないことを確認する。公開経路・権限・費用に異常があれば検証を止める。

## 6. 公開停止と撤去

許可された公開期間内に、手順4の `private` へ同じダイジェストで戻す変更セットを作る。削除対象が入口5件であることを照合し、承認後に反映する。外部からの疎通停止と検証ユーザーの無効化を確認する。検証環境を撤去する場合は[撤去手順](AWS_INFRASTRUCTURE.md)に従う。スタック削除時にも業務テーブル、CSVバケット、ユーザープールは残り得る。ECRのイメージ、PITR、ログ、秘密情報、残存データの扱いと継続費用を別途確認する。
