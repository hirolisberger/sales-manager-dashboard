# Day 23の実AWS検証手順

**2026-12-21に手順6の停止更新が完了。** [修正版APIの配備と一時権限の解除](DAY23_API_UPDATE.md)後に再公開し、CSV取り込みを含む7項目が成功した。検証担当者が `UPDATE_COMPLETE`、`private`、`WebOrigin` なしを確認した。停止後に非公開構成16件と公開用リソース0件、両Lambdaの関数URLなしを確認した。変更セットの再作成・再実行は不要。Day 25の作業完了まで基盤とデータを維持し、Webは非公開、Cognitoの検証ユーザーは有効、専用ロールの `SalesManagerWeb` は登録したままにする。API更新用の `SalesManagerApiUpdate` は解除済み。停止後の確認項目はこのページの末尾にまとめた。

[ローカル検証](DAY23_COMMANDS.md)だけならこのページのコマンドは不要。ここからは検証担当者本人が実アカウントで操作する。各段階の対象と許可を確認し、まとめて実行しない。

## 最初に確認すること

| 項目 | 確認する内容 |
| --- | --- |
| 対象 | 業務用データがない検証専用アカウント。東京 `ap-northeast-1`、新規スタック例 `sales-manager-dev` |
| 認証 | AWS CLI v2の一時認証。プロファイル名の例は `sales-manager-dev`。ルートユーザーや長期キーの利用を避ける |
| 権限 | 変更セットを作成する利用者、専用のCloudFormationサービスロール、ECRへ送信する利用者、Cognito管理者の権限を確認する |
| 費用 | [Day 22の試算](AWS_INFRASTRUCTURE.md)は少量利用の例で約0.85米ドル/月。税・転送などは別。実額は利用量による。料金の確認方法を決める。予算通知は任意 |
| 期間 | 環境はDay 25の作業完了まで保持する予定。外部公開の時間帯と終了後に残すデータは別途決める |
| 許可 | 実環境の参照、変更セットの作成、各段階の反映、イメージ送信、検証ユーザー作成、インターネット公開、削除の範囲を確認する |

チャットには準備状況・認証方式・リージョン・予算の希望・検証後の方針だけを伝えればよい。アカウント番号・ARN・認証用URL・MFAコード・キー・パスワード・トークン・CLI出力全文は送らない。認証情報をリポジトリ、Dockerイメージ、CIに入れない。

## 1. ログインと対象確認

[AWS準備ガイド](AWS_PREPARATION.md)で認証方式を選ぶ。既存のIAM Identity Centerを使うなら設定済みのプロファイルで `aws sso login --profile sales-manager-dev`。単独の検証アカウントのIAMユーザー・ロールでブラウザーログインが使える場合は `aws login --profile sales-manager-dev`。**どちらか一方**を使う。ブラウザーでの操作は本人が行う。[AWS CLIのブラウザーログイン](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

実AWSの参照が許可されたら、リポジトリのルートで新しいターミナルを開く。認証用の環境変数やMiniStack用の接続先が残っているターミナルは使わない。以降は同じターミナルで実行する。まとめて実行する指定や行末の `&&`・`\` がある場合は、そのブロックを途中で分けない。

ログイン済みなら再ログインは不要。最初の行は実際に確認したプロファイル名に合わせる。例えば `default` で確認した場合は `export AWS_PROFILE=default` を使う。スタック名とプロファイル名は別々に指定できる。

```sh
export AWS_PROFILE=sales-manager-dev
export AWS_REGION=ap-northeast-1
export AWS_IGNORE_CONFIGURED_ENDPOINT_URLS=true
export AWS_PAGER=""
aws sts get-caller-identity --query '[Account,Arn]' --output table
```

AccountとArnをコンソールの検証先、利用ロールと手元で照合する。想定外のアカウント、ルートユーザー、認証切れなら中止する。[GetCallerIdentity](https://docs.aws.amazon.com/cli/latest/reference/sts/get-caller-identity.html)は接続先の確認用で、配備の可否は判定できない。

### 初回の読み取り確認

次の2行は、今回のスタックとCloudFormation用のサービスロールだけを照会する。サービスロールは、CloudFormationが各サービスを操作するときに使う。ログインした利用者に管理者権限があっても、このロールが自動的に用意されるわけではない。

```sh
aws cloudformation describe-stacks --stack-name sales-manager-dev --query 'Stacks[0].StackStatus' --output text
aws iam get-role --role-name sales-manager-cfn-dev --query 'Role.AssumeRolePolicyDocument' --output json
```

- 1行目の[DescribeStacks](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stacks.html)で `ValidationError` と対象スタックの `does not exist` が表示されたら、新規作成の候補にできる。状態が返った場合は既存スタックなので、新規作成を止めて確認する。
- 2行目の[GetRole](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetRole.html)が `NoSuchEntity` なら、この名前のロールは見つからなかった。以下の「専用ロールがない場合」を確認する。手順2にはまだ進まない。
- ロールがある場合は、手元で信頼ポリシーを確認する。`cloudformation.amazonaws.com` に `sts:AssumeRole` を許可しているか、不要な信頼先がないか、条件が対象環境と合っているかを確認する。ロールの操作権限と利用者の[PassRole権限](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html)も別途確認する。
- どちらかで `AccessDenied` や認証切れが出た場合は存在を判定できない。出力には識別情報が含まれることがあるため、共有するのは状態やエラー名だけにする。

**ここまでの確認ではAWSリソースを作成しない。** 新規スタックの[変更セット作成](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html)では、実行前でも `REVIEW_IN_PROGRESS` のスタックができる。

### 専用ロールがない場合

今回の初回照会では、スタックは `does not exist`、ロールは `NoSuchEntity` だった。以下は新規作成する場合の手順。別名の専用ロールがある場合は重複作成せず、その用途・信頼先・権限を確認する。

**ここからはIAMへの書き込み。** 作成するのは `sales-manager-cfn-dev` というロール1件。アカウントの管理者が作成を認めた場合に限り、手順1と同じターミナルCの `sales-manager-dashboard/` で実行する。接続先が変わった場合や再ログイン後は、手順1のSTSで対象を再確認する。

1. [信頼ポリシー](../infra/aws/cloudformation-trust.yaml)を開き、`cloudformation.amazonaws.com` だけに `sts:AssumeRole` を許可することを確認する。今回使うのは[CloudFormationのサービスロール](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)。アプリ用のLambda実行ロールは後の `private` 段階で作成する。
2. このコマンドには `iam:CreateRole` が必要。[IAM自体の追加料金](https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction.html)はない。スタック、データベース、Webの公開入口は作成しない。ロールにアクセス許可ポリシーも付けない。

信頼ポリシーはYAMLで管理する。[IAMのCreateRole](https://docs.aws.amazon.com/IAM/latest/APIReference/API_CreateRole.html) はJSON文字列を受け取るため、[ローカル検証の手順1](DAY23_COMMANDS.md)で導入したPyYAMLを使い、実行時に変換する。JSONファイルは作らない。手順2のCloudFormationテンプレートはYAMLのまま渡せる。

次のブロックはまとめて実行する。`&&` でつないでいるので、変換が失敗した場合はロール作成を実行しない。

```sh
trust_policy=$(.tools/uv/bin/uv run --project apps/api --locked python -c \
  'import json, sys, yaml; print(json.dumps(yaml.safe_load(sys.stdin)))' \
  < infra/aws/cloudformation-trust.yaml) &&
aws iam create-role \
  --role-name sales-manager-cfn-dev \
  --assume-role-policy-document "$trust_policy" \
  --query 'Role.RoleName' --output text
```

[CreateRole](https://docs.aws.amazon.com/IAM/latest/APIReference/API_CreateRole.html)が成功すると `sales-manager-cfn-dev` と表示される。`EntityAlreadyExists` は既存ロールの再確認、`AccessDenied` は作成権限の確認が必要。いずれも上書きせずに止める。

成功したら次の2行を順に実行する。[wait role-exists](https://docs.aws.amazon.com/cli/latest/reference/iam/wait/role-exists.html) は取得可能になるまで待ち、成功時は無出力。2行目は信頼ポリシーを手元で確認する。作成時のファイルと同じ許可だけがあることを確認し、結果の全文は共有しない。待機が失敗しても作成を繰り返さず、まず取得結果を確認する。

```sh
aws iam wait role-exists --role-name sales-manager-cfn-dev
aws iam get-role --role-name sales-manager-cfn-dev --query 'Role.AssumeRolePolicyDocument' --output json
```

ロール作成後は、下記の「初回の実行前に権限を確認する」でアクセス許可を準備する。手順2で変更セットを既に作成した場合も、実行前に同じ確認を行う。管理者権限はロールに付けない。

### 初回の実行前に権限を確認する

ターミナルCで `sales-manager-dashboard/` を開き、手順1の認証・リージョンと対象アカウントを確認する。`default` を使用している場合はその設定を維持する。既存の変更セットがあれば**再作成せず**、次の読み取り確認から再開する。スタックがまだ存在しない場合は、最初の2行だけ実行してポリシーの準備に進む。

```sh
stack=sales-manager-dev
account=$(aws sts get-caller-identity --query Account --output text)
aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].{Status:StackStatus,Keys:Outputs[].OutputKey}' --output json
aws cloudformation list-change-sets --stack-name "$stack" --query 'Summaries[].[Status,ExecutionStatus]' --output json
```

新規作成時の `REVIEW_IN_PROGRESS` は変更セットの実行待ち。変更セット自体の `CREATE_COMPLETE` / `AVAILABLE` は計画ができたことを示す。**スタックの作成完了は別に確認する。** [AWSの変更セット仕様](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html)

#### ポリシー案を検証する（権限変更なし）

[初回用ポリシー案](../infra/aws/cloudformation-foundation-policy.yaml)は東京の `sales-manager-dev` と、今回新規に用意した `sales-manager-cfn-dev` 専用。別の環境にそのまま使わない。実AWSでの権限の過不足は未検証。

- DynamoDBのテーブル、CSVバケットとバケットポリシー、ECRの2リポジトリを自動生成名の接頭辞で絞る。Secrets Managerの署名鍵は名前を `sales-manager-dev-CursorKey-signing` と明示し、許可済みの接頭辞 `sales-manager-dev-CursorKey-` に合わせる。既存の同じ接頭辞のリソースにも権限が及び得るので、他用途と名前を共有しない。作成失敗時のロールバック用に削除権限も含む。
- CognitoはIDが自動生成されるため、[スタック名タグ](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-resource-tags.html)で絞る。リソースを事前に指定できないプール作成と乱数生成に限り `Resource: "*"` を使い、リージョンを制限する。プール作成にはリクエストタグも要求する。
- 名前やタグが想定と異なる場合は停止し、失敗イベントの対象操作とリソースを調べる。IAM変更、Lambda、API Gateway、ECRへのイメージ送信、売上データの読み書きは許可しない。手順4の追加案は初回用と分けて検査する。

[補助関数](../scripts/day23_aws.sh)を読み込む。下のブロックはまとめて実行する。接続先、信頼ポリシー、[管理ポリシー数](https://docs.aws.amazon.com/cli/latest/reference/iam/list-attached-role-policies.html)と[インラインポリシー数](https://docs.aws.amazon.com/cli/latest/reference/iam/list-role-policies.html)を確認し、両方0件のときだけYAMLの `ACCOUNT_ID` を手元で置換する。既存権限がある場合は個別に確認する。ポリシー本文を表示・共有しない。

```sh
source scripts/day23_aws.sh &&
day23_prepare_foundation_policy &&
aws accessanalyzer validate-policy --region ap-northeast-1 \
  --policy-type IDENTITY_POLICY --policy-document "$foundation_policy" \
  --query 'findings[].[findingType,issueCode]' --output json
```

「初回ポリシーの準備完了（未適用）」と `[]` が目安。[ValidatePolicy](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html) は静的検査。指摘やエラーがあればここで止め、種別とコードを確認する。検査が通っても実際に配備できる保証はない。

#### 内容を承認した場合だけロールに付与する（IAMへの書き込み）

上の検査結果と許可範囲を確認した後、同じターミナルで実行する。[PutRolePolicy](https://docs.aws.amazon.com/cli/latest/reference/iam/put-role-policy.html) は既存の同名ポリシーを更新できるため、空の専用ロールに初回だけ使う。次のブロックは括弧ごとまとめて実行する。設定直前に再生成し、検査したものと一致する場合だけ送信する。ターミナルを閉じた場合は、環境設定と検査からやり直す。

```sh
(
  reviewed_policy="${foundation_policy:?先にポリシー案を検査してください}"
  day23_prepare_foundation_policy || exit 1
  if [ "$foundation_policy" != "$reviewed_policy" ]; then
    echo 'ポリシー案が変わりました。再検査してください。' >&2
    exit 1
  fi
  aws iam put-role-policy --role-name sales-manager-cfn-dev \
    --policy-name SalesManagerFoundation --policy-document "$reviewed_policy" &&
  aws iam list-role-policies --role-name sales-manager-cfn-dev \
    --query "contains(PolicyNames, 'SalesManagerFoundation')" --output json
)
```

途中の「未適用」は再生成時の表示。最後の `true` が登録確認。`false` の場合は[IAMの反映に時間がかかることがある](https://docs.aws.amazon.com/IAM/latest/UserGuide/troubleshoot.html)ため、書き込みを繰り返さず、時間を置いて `aws iam list-role-policies` の2行だけを再実行する。ロールの割り当てと[利用者の権限](AWS_INFRASTRUCTURE.md)も確認する。既に変更セットがある場合は次の「既存の変更セットを確認する」に進む。

## 2. 初回の変更セットを作成する

東京の検証先で `sales-manager-dev` を新規作成する場合の手順。失敗した旧スタックを削除した後も `CREATE` を使う。検証担当者がターミナルCの `sales-manager-dashboard/` で、以下のブロックを一つずつ実行する。エラーや予想外の差分があれば先へ進まない。

手順1の認証と環境設定が有効で、対象のアカウント、`stack`、`account` を照合済みならそのまま使う。新しいターミナルでは手順1のログイン・対象確認後、以下で変数を設定する。今回のプロファイルは `default`。アカウント番号・ARN・認証情報は共有しない。

```sh
stack=sales-manager-dev
account=$(aws sts get-caller-identity --query Account --output text)
```

### 新しい変更セットの作成と差分確認

**ここからはAWSへの書き込み。** スタック名が未使用で、作成の許可がある場合にだけ次のブロックを1回実行する。[CreateChangeSet](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html) でレビュー用のスタックと変更計画が作られる。利用者には専用ロールへの `iam:PassRole` が必要。以前作った `sales-manager-cfn-dev` と `SalesManagerFoundation` はそのまま使う。ここではリソース10件の作成は始まらない。

```sh
unset day23_reviewed_id
source scripts/day23_aws.sh &&
day23_check_target &&
role=$(aws iam get-role --role-name sales-manager-cfn-dev --query Role.Arn --output text) &&
[ "$role" = "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ] &&
change="foundation-$(date -u +%Y%m%d%H%M%S)" &&
change_id=$(aws cloudformation create-change-set \
  --stack-name "$stack" --change-set-name "$change" --change-set-type CREATE \
  --role-arn "$role" --capabilities CAPABILITY_IAM \
  --template-body file://infra/aws/template.yaml \
  --parameters ParameterKey=Phase,ParameterValue=foundation \
  --query Id --output text) &&
aws cloudformation wait change-set-create-complete \
  --stack-name "$stack" --change-set-name "$change_id" &&
day23_review_foundation "$change_id"
```

[変更セット作成待ち](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/change-set-create-complete.html)は無出力のまま進む。完了後、操作、論理ID、リソースの種類を10行表示する。すべて `Add` で、DynamoDB 2件、S3 2件、Cognito 3件、Secrets Manager 1件、ECR 2件であることを確認する。変更や削除、Lambda、Web公開入口の追加は含まない。最後の行は次の表示になる。

```text
foundation / CREATE_COMPLETE / AVAILABLE / テンプレート一致 / 追加10件一致（未実行）
```

**ここで一度止めて差分を確認する。** 変更セットの一意なID（ARN）は同じターミナルの `day23_reviewed_id` に保持する。IDを手入力したり、出力して共有したりする必要はない。待機や照合だけが失敗した場合も、変更セットの作成を繰り返さず既存の計画を確認する。

### 既存の変更セットを確認する

上のブロックで確認済みならこの節は飛ばす。ターミナルを開き直した場合や変更セットが既にある場合は、接続先・変数を確認後、次の読み取り操作で再開できる。

```sh
source scripts/day23_aws.sh &&
day23_review_foundation
```

[確認用の関数](../scripts/day23_aws.sh)は `REVIEW_IN_PROGRESS` のスタックと専用ロールを確認し、[一覧](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-change-sets.html)にある `foundation-` で始まる変更セット1件をIDで特定する。候補が複数ある場合、作成時に取得したIDと異なる場合、ロールが確認できない場合は停止する。引数なしで再開したときは表示された差分を改めて確認する。

[DescribeChangeSet](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-change-set.html) の状態、`Phase`、変更内容を[初回構成](../scripts/verify_day22_infra.py)と照合し、[GetTemplate](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/get-template.html) の `Original` と手元の `infra/aws/template.yaml` を比較する。照合に失敗すると以前の確認済みIDもクリアする。実行時に決まる値やIAM権限の過不足は、この照合だけでは分からない。

候補の状態を調べるだけなら次を使う。失敗理由の全文には識別情報が含まれ得るため、共有しない。

```sh
aws cloudformation list-change-sets --stack-name "$stack" \
  --query 'Summaries[].[ChangeSetName,Status,ExecutionStatus]' --output table
```

### 初回の変更セットを実行する

**ここから実AWSに10件を作成する。** 公開前でも[Secrets Managerの鍵の保管](https://aws.amazon.com/secrets-manager/pricing/)などに料金が発生し得る。[費用の前提と撤去方法](AWS_INFRASTRUCTURE.md)、対象と差分を確認し、反映を許可した場合に限り、同じターミナルCで次のブロックを実行する。コンソールで実行済みの場合はこのブロックを飛ばす。

```sh
day23_review_foundation "${day23_reviewed_id:-}" &&
aws cloudformation execute-change-set \
  --stack-name "$stack" --change-set-name "$day23_reviewed_id" &&
aws cloudformation wait stack-create-complete --stack-name "$stack" &&
aws cloudformation describe-stacks --stack-name "$stack" \
  --query 'Stacks[0].{Status:StackStatus,Keys:Outputs[].OutputKey}' --output json
```

冒頭の「未実行」は実行直前の再照合結果。前に確認したIDと一致したときだけ [ExecuteChangeSet](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html) にそのIDを渡す。[スタック作成待ち](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/stack-create-complete.html)は30秒ごとに状態を照会する。待機中は無出力で、成功時に最後のコマンドが状態と出力キーを表示する。途中で中断・失敗した場合は実行を繰り返さず、次の照会だけを使う。

### スタック作成完了を確認する

同じターミナルCで以下を実行する。[スタックの照会](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stacks.html)は読み取り専用で、出力値を表示しない。初回は `Status` が `CREATE_COMPLETE`、`Keys` に `ApiRepository`、`WebRepository`、`UserPoolId` が表示される想定。順序は問わない。

```sh
aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].{Status:StackStatus,Keys:Outputs[].OutputKey}' --output json
```

- `CREATE_IN_PROGRESS` の間は[出力がまだ利用できない](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/outputs-section-structure.html)。完了後に照会だけを繰り返す。
- `CREATE_FAILED` や `ROLLBACK_` で始まる状態なら止める。「イベント」で単なる作成キャンセルを除いた最初の失敗を探す。共有するのは論理IDとエラー種別だけにし、識別情報や理由全文は送らない。失敗を理由にスタックを削除したり、権限を一括で広げたりしない。
- 初回の作成完了とECRの出力2件を確認してから手順3に進む。以前の `None` 入りの変数は再利用しない。
- スタック作成後の [list-change-sets](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-change-sets.html) が `[]` でも、手順2をやり直す必要はない。このコマンドはアクティブな変更セットを一覧にする。今回のようにスタックが `CREATE_COMPLETE` で出力キーが揃っていれば手順3へ進む。

#### スタックが `REVIEW_IN_PROGRESS` のままの場合

初回は[変更セットを実行するまで](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html)この状態で、`Keys` が `null` でも異常ではない。`day23_review_foundation` と `describe-stacks` は照会のみ。実行を確定したか不明な場合は、次の読み取りで[変更セットの実行状態](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-change-sets.html)を確認する。

```sh
aws cloudformation list-change-sets --stack-name sales-manager-dev \
  --region ap-northeast-1 \
  --query 'Summaries[].{Status:Status,ExecutionStatus:ExecutionStatus}' --output json
```

- 変更セットが `CREATE_COMPLETE` / `AVAILABLE` でまだ実行していなければ、上の「既存の変更セットを確認する」で照合する。実行を確定した場合は再実行せず、アカウント・リージョン・スタック名と実行結果を確認する。
- `EXECUTE_IN_PROGRESS` または `EXECUTE_COMPLETE` なら、スタックの状態を再照会する。スタックが `REVIEW_IN_PROGRESS` のまま候補が0件または複数件のときや実行に失敗したときは、対象とイベントを確認する。

### 初回作成のロールバックから復旧する

今回の初回実行では、CloudFormationが専用ロールで `secretsmanager:CreateSecret` を呼び出し、`AccessDenied` になった。`CursorKey` の自動生成名は `CursorKey-…` で始まり、[初回ポリシー](../infra/aws/cloudformation-foundation-policy.yaml)が許可する `sales-manager-dev-CursorKey-*` に一致しなかった。[テンプレート](../infra/aws/template.yaml)に `Name` を明示して修正した。[シークレットのARN](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-secretsmanager-secret.html)の末尾のランダムな6文字はAWSが付ける。

#### 状態と失敗箇所を調べる（読み取りのみ）

ターミナルCで手順1の接続先を確認してから実行する。`CREATE_FAILED` には他の失敗に伴うキャンセルも含まれる。次のコマンドはイベントの理由全文を表示せず、キャンセル、拒否された操作、その他に分類する。`other` はコンソールのイベントで理由を手元で確認する。論理IDと状態以外の識別情報は共有しない。

```sh
aws cloudformation describe-stacks --stack-name sales-manager-dev --region ap-northeast-1 --query 'Stacks[0].StackStatus' --output text
aws cloudformation describe-stack-events --stack-name sales-manager-dev --region ap-northeast-1 --query "StackEvents[?ResourceStatus=='CREATE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output json | python3 -c '
import json, re, sys
for name, reason in json.load(sys.stdin):
    reason = reason or ""
    action = re.search(r"perform: ([a-z0-9-]+:[A-Za-z0-9]+)", reason)
    print(name, "cancelled" if "cancel" in reason.lower() else action.group(1) if action else "other")'
aws cloudformation list-stack-resources --stack-name sales-manager-dev --region ap-northeast-1 --query 'StackResourceSummaries[].[LogicalResourceId,ResourceStatus]' --output json
```

今回の照会では `CursorKey` のみが `secretsmanager:CreateSecret` で拒否された。`Users`、`Exports`、`ApiImages`、`WebImages`、`Sessions`、`Sales` はキャンセルだった。リソース一覧は7件とも `DELETE_COMPLETE` で、スタック自体はこの時点で `ROLLBACK_COMPLETE` だった。その後、検証担当者が失敗したスタックの削除完了を報告した。中止された6件については、作成権限の検証は終わっていない。

#### 再作成の前に確認すること

1. [スタックの状態](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html)を確認する。`ROLLBACK_IN_PROGRESS` なら待つ。`ROLLBACK_FAILED` や `DELETE_FAILED` なら削除に失敗したリソースの理由を調べ、強制削除しない。初回作成失敗後の `ROLLBACK_COMPLETE` ではスタックの更新や元の変更セットの再実行はできない。
2. [リソース一覧](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-stack-resources.html)を確認する。初回作成のロールバックでは [RetainExceptOnCreate](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html) の対象も削除される。削除が完了していないもの、保持されたもの、別の失敗があれば先に調べる。既存の同名シークレットがある場合は削除や上書きをせず、用途を確認する。
3. **初回の失敗スタックの削除を許可した場合だけ**、検証先・東京リージョン・スタック名・残存資源を再確認し、コンソールで[対象スタックを通常削除](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-delete-stack.html)する。東京のCloudFormationで `sales-manager-dev` が `ROLLBACK_COMPLETE` であることを確認して選択し、「削除」から確認画面へ進む。スタック外の `sales-manager-cfn-dev` と `SalesManagerFoundation` は削除・再登録しない。
4. 旧スタックが `DELETE_COMPLETE` になり同名スタックが利用できる状態になった後、再作成の許可を得たら手順2に戻る。修正後のテンプレートから新しい `CREATE` 変更セットを作成する。古い計画には手元の修正が反映されない。補助関数を読み込み直し「テンプレート一致」と「追加10件一致」を確認する。反映前に費用と対象を確認し、実行の許可を得る。スタックの作成完了までは手順3に進まない。

コンソールで削除を確定した後は、同じターミナルCで次のコマンドを使える。[削除完了の待機](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/stack-delete-complete.html)は照会のみで、削除を開始しない。成功するまで無出力。失敗した場合はスタックのイベントを確認し、再作成を止める。

```sh
aws cloudformation wait stack-delete-complete \
  --region ap-northeast-1 --stack-name sales-manager-dev &&
echo 'スタック削除の待機が完了しました'
```

## 3. ECRにイメージを登録する

### 送信先を確認する（読み取りのみ）

`Login Succeeded` はレジストリへのログイン成功を示す。スタックが `REVIEW_IN_PROGRESS` のままでは送信先の出力がなく、取得した `None` を使うと `None:day23-…` になり、Dockerがイメージ名を拒否する。小文字に直すと[別のレジストリを指す可能性がある](https://docs.docker.com/reference/cli/docker/image/tag/)ため、タグ付けと送信を止める。手順2で作成完了を確認してから、必ず送信先を再取得する。既に代入した変数はスタックが完成しても自動では変わらない。

手順1の環境設定と `stack`、`account` がある同じターミナルCで次をまとめて実行する。送信は行わない。古い送信先とダイジェストを破棄し、スタックの状態と2件の出力を照合する。両方が同じアカウント・東京リージョンのECRを指し、異なる有効な名前である場合だけ変数を設定する。

```sh
source scripts/day23_aws.sh &&
day23_prepare_ecr
```

`送信先2件の確認完了 (day23-…)` と表示されれば、API用とWeb用のURIを同じシェルに設定できた。ここではDockerのログインや送信は行わない。タグの末尾は現在のGitコミットで変わる。エラーなら送信を止め、手順1の環境設定と `stack`、`account` を確認する。

### 送信を許可した場合のみ実行する

「送信先2件の確認完了」と表示されたら、手元で `ApiRepository`、`WebRepository` と[検証した2イメージ](DAY23_COMMANDS.md)を照合する。タグに使うコミットとビルド内容が異なる場合や、同じタグを既に使用している場合は中止する。Dockerの認証保管先にはOSの資格情報ストアを設定する。リポジトリURIや認証結果は共有しない。[ECRの送信手順](https://docs.aws.amazon.com/AmazonECR/latest/userguide/docker-push-ecr-image.html)

以下は分割せずに実行する。送信先を再確認してから、APIとWebを**それぞれ1回ずつ**タグ付けする。途中で失敗したら以降の処理は実行されない。APIだけ送信に成功した場合は、再実行前に登録状況と失敗した箇所を確認する。

```sh
source scripts/day23_aws.sh &&
day23_prepare_ecr && (
  set -o pipefail
  docker image inspect sales-manager-api:day23 sales-manager-web:day23 >/dev/null &&
  aws ecr get-login-password | docker login --username AWS --password-stdin "$registry" &&
  docker tag sales-manager-api:day23 "$api_repo:$tag" &&
  docker tag sales-manager-web:day23 "$web_repo:$tag" &&
  docker push "$api_repo:$tag" &&
  docker push "$web_repo:$tag"
)
```

`get-login-password` を単独で実行しない。両方の送信が成功した後にだけダイジェストを以下で取得し、pushの結果と一致することを確認する。作業用に新しくログインした場合は使用後に `docker logout "$registry"` で終了する。他の作業で使用中のログインを解除しない。

```sh
api_digest=$(aws ecr describe-images --repository-name "${api_repo#*/}" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
web_digest=$(aws ecr describe-images --repository-name "${web_repo#*/}" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
```

`$(...)` の標準出力は変数に入るので、上の2行は正常時も何も表示しない。手元でそれぞれの送信結果と照合する。ダイジェスト取得後に `day23_prepare_ecr` を呼ぶと、両方の変数がクリアされる。

## 4. 非公開で関数・実行ロール・ロググループを追加する

初回用の `SalesManagerFoundation` にはLambda関数・IAMロール・CloudWatch Logsのロググループを作る権限がない。`CAPABILITY_IAM` は[IAMリソースを含むことの確認](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html)で、[サービスロール](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)の権限は増えない。ここでは計画だけを作成し、追加権限を確認するまで実行を保留する。

### 非公開の変更セットを作る

作成の許可を得たら、手順3と同じターミナルCで次のブロックを実行する。ダイジェストは両方とも `sha256:` と64文字の小文字16進数であることを確認する。

```sh
unset reviewed_update_id update_id
source scripts/day23_aws.sh &&
day23_check_target &&
role=$(aws iam get-role --role-name sales-manager-cfn-dev --query Role.Arn --output text) &&
[ "$role" = "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ] &&
change="private-$(date -u +%Y%m%d%H%M%S)" &&
update_id=$(aws cloudformation create-change-set \
  --stack-name "$stack" --change-set-name "$change" --change-set-type UPDATE \
  --role-arn "$role" --capabilities CAPABILITY_IAM \
  --template-body file://infra/aws/template.yaml \
  --parameters ParameterKey=Phase,ParameterValue=private ParameterKey=ApiDigest,ParameterValue="$api_digest" ParameterKey=WebDigest,ParameterValue="$web_digest" \
  --query Id --output text)
```

### 作成結果を確認する（読み取り専用）

`update_id=$(...)` も正常時は何も表示しない。途中のロール照合で止まっても無言になることがある。プロンプトに戻ったら、**作成コマンドは繰り返さず**、同じターミナルCで次だけを実行する。変更セットのID、ダイジェスト、エラー理由の全文は共有しない。

```sh
source scripts/day23_aws.sh && day23_check_target &&
if [ -n "${update_id:-}" ] && [ "$update_id" != None ]; then
  aws cloudformation describe-change-set --stack-name "$stack" --change-set-name "$update_id" \
    --query "{Status:Status,Execution:ExecutionStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Changes:Changes[].[ResourceChange.Action,ResourceChange.LogicalResourceId]}" --output json
else
  echo '変更セットIDが未設定です'
  aws cloudformation list-change-sets --stack-name "$stack" --query 'Summaries[].[Status,ExecutionStatus]' --output json
fi
```

- `CREATE_PENDING` または `CREATE_IN_PROGRESS` なら、少し待ってこの照会だけを繰り返す。
- `CREATE_COMPLETE` / `AVAILABLE`、`Phase` が `["private"]`、差分が `ApiFunction`、`WebFunction`、`ApiRole`、`WebRole`、`ApiLogs`、`WebLogs` の `Add` 6件だけなら、基盤から非公開構成に移る計画が完成した。関数はまだ配備されていない。
- ID未設定なら一覧は参考情報。対象を特定できない場合や、`FAILED`、想定外の差分がある場合は止める。必要に応じて手元でロール照合と作成時のエラーを確認する。一覧の先頭を自動で選ばない。

### 非公開配備用の追加ポリシーを検査する（権限変更なし）

[追加案のYAML](../infra/aws/cloudformation-private-policy.yaml)は東京の `sales-manager-dev` を初めて `foundation` から `private` に更新するためのもの。初回の `SalesManagerFoundation` を残し、CloudFormation用サービスロール `sales-manager-cfn-dev` にだけ追加する想定。ログイン利用者やアプリの実行ロールには付けない。

| 対象 | 追加案で許可する範囲 |
| --- | --- |
| ECR | スタックの出力から特定した2リポジトリのイメージとレイヤーを取得する。[関数作成者のECR権限](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html)のうちリポジトリポリシーの取得・設定は初回分に含む |
| IAM | 専用パス `/sales-manager-dev/` で名前が `sales-manager-dev-ApiRole-` または `sales-manager-dev-WebRole-` で始まるロールの作成、確認、タグ付け、インラインポリシー管理、削除。[PassRole](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_passrole.html) の渡し先はLambdaのみ |
| Lambda | `sales-manager-dev-api` と `sales-manager-dev-web` の作成、確認、タグ付け、削除。関数URL、一般公開やAPI Gatewayの操作は含めない |
| CloudWatch Logs | 上記2関数の[ロググループ](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_LogGroup.html)の作成、保持期間の設定、タグ付け、確認、削除。[リソース指定に対応しない一覧照会](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatchlogs.html)3種類のみ東京リージョン全体を対象にする。ログ本文の取得は含めない |

削除権限は作成失敗時のロールバックや撤去にも使う。`iam:PutRolePolicy` は該当する実行ロールの権限を書き換えられる。専用パス・接頭辞を他用途で共有せず、[このサービスロールを使ってスタックを更新できる利用者](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)を信頼した担当者に絞る。別用途のロールが一致する場合や、更新権限の範囲が不明な場合は付与を保留する。

手順3・4と同じターミナルCで次をまとめて実行する。[補助関数](../scripts/day23_aws.sh)が対象アカウント、基盤・ロール、スタックの出力先でのタグとダイジェスト、変更セットを照会する。[照合処理](../scripts/day23_private.py)で手元のテンプレート、ダイジェスト、差分6件、信頼先を検査し、対象アカウントとリポジトリ名を手元で補う。既存の管理ポリシーは0件、インラインポリシー名は `SalesManagerFoundation` だけの状態を想定する。既存ポリシー本文や組織の権限制限は別途確認する。

```sh
source scripts/day23_aws.sh &&
day23_prepare_private_policy &&
aws accessanalyzer validate-policy --region ap-northeast-1 \
  --policy-type IDENTITY_POLICY --policy-document "$private_policy" \
  --query 'findings[].[findingType,issueCode]' --output json
```

「private / ECR 2件・テンプレート・追加6件一致 / 追加ポリシーの準備完了（未適用）」に続いて `[]` なら、[ValidatePolicy](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html) の指摘は0件。実際のアクセス許可はまだ変わらない。指摘やエラーがあれば停止し、種別とコードだけを共有する。

### 追加権限を承認した場合だけ登録する（IAMへの書き込み）

許可範囲を確認し、追加を承認した場合だけ、**同じターミナルCで括弧を含めて**以下を一度実行する。再照合で内容が変わった場合や既に `SalesManagerPrivate` がある場合は、[PutRolePolicy](https://docs.aws.amazon.com/cli/latest/reference/iam/put-role-policy.html) の前に止まる。検査中に別の担当者がIAMを変更しないようにする。変更セットは実行しない。

```sh
(
  checked_policy="${private_policy:?追加ポリシーの検査から再開してください}"
  day23_prepare_private_policy || exit 1
  if [ "$private_policy" != "$checked_policy" ]; then
    echo '追加ポリシー案が変わりました。再検査してください。' >&2
    exit 1
  fi
  aws iam put-role-policy --role-name sales-manager-cfn-dev \
    --policy-name SalesManagerPrivate --policy-document "$checked_policy" &&
  aws iam list-role-policies --role-name sales-manager-cfn-dev \
    --query "contains(PolicyNames, 'SalesManagerPrivate')" --output json
)
```

途中の「未適用」は再照合時の表示。最後の `true` は追加ポリシー名の登録確認。`false` の場合は少し待って最後の `aws iam list-role-policies` の2行だけを再実行する。エラーや中断時は書き込みを繰り返さず、まず登録状況を確認する。ここでいったん止める。関数の配備には別に変更セットの確認と反映許可が必要。

### 既存の非公開計画を再確認する（読み取り専用）

登録確認が `true` なら、**手順5へ進む前に**同じターミナルCで以下を実行する。別の変更セットを選択した後もここから再開する。変数 `tag`、`api_digest`、`web_digest` は手順3のものを使う。

```sh
source scripts/day23_aws.sh &&
day23_review_private
```

この確認では、以前の `update_id` と `reviewed_update_id` を解除する。[変更セット一覧](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-change-sets.html)で `private-` から始まる実行待ちの候補が1件だけあることを確認し、以下を再照合する。

- スタックが `CREATE_COMPLETE` / `foundation`。変更セットは `CREATE_COMPLETE` / `AVAILABLE` / `private`。
- 差分は `ApiFunction`、`WebFunction`、`ApiLogs`、`WebLogs`、`ApiRole`、`WebRole` の追加6件だけ。テンプレートとECRの2イメージも一致。
- 専用ロールの信頼先、管理ポリシー0件、インラインポリシー名2件と[登録済みの追加ポリシー本文](https://docs.aws.amazon.com/cli/latest/reference/iam/get-role-policy.html)が一致。

すべて通ると `foundation → private / CREATE_COMPLETE / AVAILABLE / 追加6件・ECR・テンプレート・追加ポリシー一致（未実行）` と表示し、IDを `day23_private_id` に保持する。候補が0件・複数件、差分や権限が想定外なら停止する。ここまでで関数は作成されない。

### 非公開の6件だけを反映する（CloudFormationへの書き込み）

検証担当者が6件の作成と費用を承認し、同じスタックに残るほかの変更セットが不要だと確認した場合だけ実行する。[CloudFormationは変更セットの実行時に同じスタックのほかの変更セットを削除する](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html)。先に作った `public` の計画を手動で削除・実行する必要はない。Webの公開は手順5で別途確認する。

上の照合に成功した同じターミナルCで、括弧を含めて1回実行する。直前にも同じIDと内容を照合し、失敗時は実行しない。

```sh
(
  checked_id="${day23_private_id:?先にday23_review_privateを実行してください}"
  day23_review_private "$checked_id" &&
  aws cloudformation execute-change-set --stack-name "$stack" --change-set-name "$checked_id" &&
  aws cloudformation wait stack-update-complete --stack-name "$stack" &&
  aws cloudformation describe-stacks --stack-name "$stack" \
    --query "Stacks[0].{Status:StackStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Keys:Outputs[].OutputKey}" --output json
)
```

途中の「未実行」は再照合時の表示。最後のスタックが `UPDATE_COMPLETE`、`Phase` が `["private"]`、出力キーに `WebOrigin` がないことを確認する。[作成成功だけでは更新の成功は保証されない](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)。エラーや待機中断時は実行を繰り返さず、最後の `describe-stacks` の2行だけで現状を確認する。更新中やロールバック時は手順5に進まない。

### 非公開で動作確認する

手順1の環境設定、`stack`、`account` があるターミナルCを使う。手元のFastAPI・Next.js・MiniStackは起動不要。[確認用スクリプト](../scripts/day23_check_lambda.py)はPython標準ライブラリとAWS CLI v2を使う。設定やCLIエラーの全文、リクエストID、関数の応答本文は共有しない。

#### 1. 配備された2関数の設定を照会する

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
DAY23_ACCOUNT="$account" python3 scripts/day23_check_lambda.py
```

端末の `account` をこのコマンドだけに渡し、スタックの状態、`Phase`、`WebOrigin` がないことを確認する。続けて[GetFunction](https://docs.aws.amazon.com/cli/latest/reference/lambda/get-function.html)で両関数の `Active` / `Successful`、スタック指定のイメージURIとダイジェスト、実行ロールのパスと名前の接頭辞を照合する。[関数URL一覧](https://docs.aws.amazon.com/cli/latest/reference/lambda/list-function-url-configs.html)が空であることも確認する。この段階では関数を呼び出さない。

#### 2. APIとWebのLambdaを直接呼び出す

実アカウントでの動作確認を許可した場合のみ、以下をまとめて実行する。呼び出し権限は検証担当者に必要。関数実行やログ保存などの費用が発生し得る。配備設定を再確認してから、[HTTP API形式のイベント](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html)を使い、認証情報をイベントに入れずにGETを3回実行する。商品や売上の登録、Web公開、検証ユーザー作成は行わない。

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
DAY23_ACCOUNT="$account" python3 scripts/day23_check_lambda.py --invoke
```

| 対象 | 正常と判定する条件 |
| --- | --- |
| API `GET /health` | 200で `status` が `ok` |
| API `GET /products` | 未認証のため401で `UNAUTHENTICATED` |
| Web `GET /login` | 200で「管理者ログイン」を含む |

[Lambdaの同期呼び出し](https://docs.aws.amazon.com/cli/latest/reference/lambda/invoke.html)で `StatusCode` が200でも関数が失敗している場合がある。`FunctionError` と応答内の `statusCode`、本文を確認する。応答は `.cache/` 内の一時ディレクトリに保存し、通常終了時や検査失敗時に削除する。失敗したら手順5へ進まず、表示された確認項目とエラー種別を確認する。成功してもCognitoログイン、公開URL経由の通信、業務操作は別途確認が必要。

### 検証ユーザーを準備する

対象はこの売上管理アプリにログインする検証用の店舗管理者1人。IAMユーザーの作成や権限変更は行わない。引き続きターミナルCで、リポジトリのルートから実行する。ターミナルを開き直した場合は手順1で接続先を照合し直す。

#### 1. グループ名と人数を確認する（読み取りのみ）

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
DAY23_ACCOUNT="$account" python3 scripts/day23_cognito.py
```

[確認スクリプト](../scripts/day23_cognito.py)は非公開の配備状態を再照会し、スタック出力の `UserPoolId` を使う。グループにIAMロールが関連付けられている場合は停止する。初回は末尾が `sales-demo-admins / ユーザー数 0` になる。既存ユーザーがいれば作成に進まず、対象者が分かる場合だけ下の `--verify` で確認する。

#### 2. 初回だけ、許可を得て検証ユーザーを作成する（書き込みあり）

アプリは初回のパスワード変更画面に対応していない。管理者が[通知を抑止して新規作成](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_AdminCreateUser.html)し、作成結果を確認したそのユーザーに限り[初回変更不要のパスワードを設定](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-set-user-password.html)する。有効かつ `CONFIRMED` になったことを確認してから[グループに追加](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-add-user-to-group.html)する。[AdminGetUser](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/admin-get-user.html) は月間アクティブユーザーの算定対象になるため、利用状況により費用が発生し得る。

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
DAY23_ACCOUNT="$account" python3 scripts/day23_cognito.py --create
```

1. 画面の案内が出てから架空のユーザー名を入れる。半角英数字と `.`、`_`、`+`、`-` で1〜128文字。実名やメールアドレスを使わない。
2. このアプリ専用に生成したパスワードを2回入力する。空白なしの半角14〜256文字で、英大文字・小文字・数字・記号をすべて含める。入力中は画面に文字が出ない。パスワード管理ツールに保管し、コマンド、チャット、Gitに貼らない。
3. 最後に `CONFIRMED / Enabled / sales-demo-admins OK` と表示されたら完了。Webは引き続き非公開。手順5へ自動では進まない。

スクリプトはユーザー名を標準入力から、パスワードを専用のパイプからAWS CLIへ渡す。どちらの値も引数・環境変数・作業ファイルに書き込まない。[AWS CLIの履歴](https://docs.aws.amazon.com/cli/latest/reference/history/)の記録が有効な場合やパスワード入力を隠せない場合は作成を中止する。端末の録画やデバッグログを無効にした環境で操作する。

**`get-group` で停止した場合**はユーザー作成前。旧版の `cognito-idp get-group: AWS CLI error` は、手元のAWS CLIで標準入力のJSONを解析できずに再現した。修正版はプールIDとグループ名を個別に指定する。手順2を再実行すると、作成前にグループと人数を再確認する。再び失敗したら、操作名と[終了コード](https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-returncodes.html)だけ共有する。

#### 3. 既存ユーザーの状態を確認する場合（読み取りのみ）

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
DAY23_ACCOUNT="$account" python3 scripts/day23_cognito.py --verify
```

ユーザー名だけを入力する。`admin-create-user` 以降のエラーでは、一部の処理だけが完了している可能性がある。`--create` を再実行せず、ユーザーの状態とグループを確認する。失敗時の共有は操作名とエラー名だけでよい。MFAなど組織の設定は維持し、必要な追加認証にアプリが対応していない場合は公開を保留する。手順6で公開停止後の状態を確認する。今回の検証ユーザーはDay 25の作業完了まで有効にしておく。

## 5. 明示的な許可を受けてWebを公開する

### 変更セットを新しく作る場合だけ

非公開の動作確認後に、変更セット作成の許可を得てから進める。すでに作成を依頼した場合は次の照会に進む。**変更セットの実行には、別途、公開用の権限確認と公開許可が必要。** `foundation` から直接 `public` を計画すると、非公開の6件と公開入口の5件がまとめて追加対象になる。`UsePreviousValue=true` は現在のスタックの値を使う。未実行の `private` 変更セットの値は引き継がない。

この段階の変更セットを反映するとインターネットからの接続が可能になる。費用の確認方法、認証・拒否試験、公開終了時刻、対象を確認する。HTTP APIのルート認証は `NONE` で、アプリ側の権限確認が必須。ログイン要求の制限は各実行環境単位で、全体の試行数は保証しない。機密データを入れない。

```sh
unset reviewed_update_id update_id
source scripts/day23_aws.sh &&
web_target=public &&
day23_check_web_transition "$web_target" &&
role=$(aws iam get-role --role-name sales-manager-cfn-dev --query Role.Arn --output text) &&
[ "$role" = "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ] &&
change="public-$(date -u +%Y%m%d%H%M%S)" &&
update_id=$(aws cloudformation create-change-set \
  --stack-name "$stack" --change-set-name "$change" --change-set-type UPDATE \
  --role-arn "$role" --capabilities CAPABILITY_IAM \
  --template-body file://infra/aws/template.yaml \
  --parameters ParameterKey=Phase,ParameterValue=public ParameterKey=ApiDigest,UsePreviousValue=true ParameterKey=WebDigest,UsePreviousValue=true \
  --query Id --output text)
```

### 作成を依頼した変更セットを照会する

直前の `update_id=$(...)` はCLIの出力をシェル変数に格納するので、成功時にIDは画面に出ない。無出力だけで作成完了とは判断しない。ターミナルCでプロンプトが戻ったら、次のブロックを実行する。AWS上の設定は変更しない。

```sh
source scripts/day23_aws.sh && day23_check_target &&
if [ -n "${update_id:-}" ] && [ "$update_id" != None ]; then
  aws cloudformation describe-change-set --stack-name "$stack" --change-set-name "$update_id" \
    --query "{Status:Status,Execution:ExecutionStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Changes:Changes[].[ResourceChange.Action,ResourceChange.LogicalResourceId,ResourceChange.Replacement]}" --output json
else
  echo '変更セットIDが未設定です'
  aws cloudformation list-change-sets --stack-name "$stack" \
    --query "Summaries[].[starts_with(ChangeSetName,'public-'),Status,ExecutionStatus]" --output json
fi
```

- `CREATE_PENDING` や `CREATE_IN_PROGRESS` の間は、少し待って照会だけ繰り返す。IDが未設定なら、一覧の先頭の真偽値が `public-` で始まる候補を示す。候補を自動で選択しない。
- [変更セットの詳細](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-change-set.html)が `CREATE_COMPLETE` / `AVAILABLE`、`Phase` が `["public"]` であれば、下表の差分と照合する。想定外の差分、失敗、対象の特定ができない場合は停止する。以前の追加11件の計画は使わない。

| 操作 | 論理ID | 確認する内容 |
| --- | --- | --- |
| `Add` | `FrontDoor`、`WebIntegration`、`WebRoute`、`AllowWebInvoke`、`WebStage` | Webの入口と呼び出し許可の5件 |
| `Modify` | `WebFunction` | `PUBLIC_ORIGIN` の更新。置換なし（`Replacement` が `False`） |

### 公開前の確認で止める

[変更セットの作成](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)だけでは公開されず、反映時の成功も保証されない。手順4までの基盤・非公開用ポリシーには、[API Gatewayの管理](https://docs.aws.amazon.com/service-authorization/latest/reference/list_apigatewayv2.html)や[Lambdaの設定・呼び出し許可の変更](https://docs.aws.amazon.com/service-authorization/latest/reference/list_lambda.html)に必要な操作が含まれていない。利用者の権限とは別に、[CloudFormationサービスロール](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)の公開・停止・ロールバックに必要な権限を確認する。公開時間、停止手順、費用、明示的な反映許可を確認するまで公開用の変更セットを実行しない。

すでに修正済みの `SalesManagerWeb` を登録している場合は、公開用ポリシーの準備と登録を省き、`day23_review_web` で新しい計画と登録内容を照合する。一時権限 `SalesManagerApiUpdate` が残っていれば再公開に進まない。

### 公開・停止用の追加ポリシー案を検査する

[公開用の追加案](../infra/aws/cloudformation-web-policy.yaml)は東京の検証環境専用。次の操作は読み取りと[静的検査](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html)だけを行う。変更セットを作ったターミナルCで実行する。`update_id`、`account`、`stack` を維持し、ポリシー本文は貼り付けたり表示したりしない。

```sh
source scripts/day23_aws.sh &&
day23_prepare_web_policy &&
aws accessanalyzer validate-policy --region ap-northeast-1 \
  --policy-type IDENTITY_POLICY --policy-document "$web_policy" \
  --query 'findings[].[findingType,issueCode]' --output json
```

[照合処理](../scripts/day23_web.py)は対象アカウント、現在のスタック・サービスロール、変更セットID、テンプレート、Phase、両イメージのダイジェスト、リソース差分を確認する。東京のAPI Gateway v2が0件で、専用ロールの信頼先、既存の管理ポリシー数0、インラインポリシー名2件が想定どおりのときだけ `web_policy` に案を入れる。以前の2件はこの操作では本文まで再照合しない。

- API作成と削除は名前 `sales-manager-dev` を条件にする。API IDは作成前に決まらないため、東京の `/apis/*` の参照と、統合・ルート・ステージの作成や削除にはワイルドカードが残る。**この間に別のAPIを作ると、そのAPIにも一部の権限が及ぶ。** 他の環境と共有せず、検証中は別のAPIを作らない。既存APIがあれば付与を中止する。
- [CloudFormationのLambda更新](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html)で設定とコードの更新権限を使う。対象は `sales-manager-dev-web` のみ。今回の計画では配備済みのイメージを維持する。`lambda:AddPermission` の許可先は `apigateway.amazonaws.com` に限定する。API関数の公開権限やIAM権限はこの追加案に含めない。
- 最後が `[]` なら指摘0件。ここで一度停止する。実行時の権限充足や公開の承認を意味しない。指摘があれば種別とコードを確認する。

- 修正版では `TagWebStageOnCreate` を追加した。東京の `/apis/*/stages` に対する `apigateway:TagResource` のみで、API ID部分はほかのAPIにも一致する。[AWSのリソース定義](https://docs.aws.amazon.com/service-authorization/latest/reference/list_apigatewayv2.html)の `Stages` に当たる。下の「WebStageのタグ付けが拒否された場合」に検査結果の相違を記載した。初回登録時に同じ指摘が出た場合も、指摘箇所と許可範囲の確認が必要。登録済みロールの修復コマンドは使わない。

### 公開用の権限付与を許可した場合のみ

対象はスタック専用の `sales-manager-cfn-dev` ロール。検査結果を確認し、未解決の指摘がある場合はここで止める。指摘がない場合、または後述のタグ付け1件の判定差を検証担当者が確認して受け入れた場合に、上記のワイルドカードを含む `SalesManagerWeb` の追加を許可した場合だけ次を実行する。[PutRolePolicy](https://docs.aws.amazon.com/cli/latest/reference/iam/put-role-policy.html) は同名のポリシーを更新できるため、付与前に既存2件の名前と検査した案の一致を再確認する。既存の2件は残す。途中の「未適用」は付与前の再照合の表示。スタックの更新や公開は行わない。

```sh
(
  checked_policy="${web_policy:?公開用ポリシー案の検査から再開してください}"
  day23_prepare_web_policy || exit 1
  if [ "$web_policy" != "$checked_policy" ]; then
    echo '公開用ポリシー案が変わりました。再検査してください。' >&2
    exit 1
  fi
  aws iam put-role-policy --role-name sales-manager-cfn-dev \
    --policy-name SalesManagerWeb --policy-document "$checked_policy" &&
  day23_review_web
)
```

最後が `公開用ポリシー一致（未実行）` なら登録した本文まで一致。付与後の照合で失敗した場合、[IAMの変更が反映されるまで時間がかかる](https://docs.aws.amazon.com/IAM/latest/UserGuide/troubleshoot.html)ことがある。書き込みを繰り返さず、少し待って同じターミナルで `day23_review_web` だけを再実行する。**ここで停止する。** 公開時間と停止手順を決め、公開許可を別途確認する。

### 照合済みの変更セットでWebを公開する

**ここからはインターネット公開を伴う。** 公開許可を得た計画だけを実行する。第三者からもログイン画面にアクセスでき、リクエストや通信などの費用が発生し得る。架空の検証データだけを使う。

今回の検証枠は約60分。終了予定時刻までに手順6で手動停止する。自動停止はない。再試行でも終了予定時刻は延ばさず、停止の更新にかかる時間を確保する。検証が早く終わればその時点で停止に進む。非公開へ戻しても基盤はDay 25まで維持する。

登録時の括弧内で設定した `reviewed_update_id` は親シェルに残らない。変更セットを作成した同じターミナルCで、既存の `update_id` を使いもう一度照合してから[変更セットを実行](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html)する。変更セットの再作成やIAMの再登録は不要。

```sh
source scripts/day23_aws.sh &&
web_target=public &&
day23_review_web &&
[ -n "${reviewed_update_id:-}" ] && [ "$reviewed_update_id" = "${update_id:-}" ] &&
aws cloudformation execute-change-set \
  --stack-name "$stack" --change-set-name "$reviewed_update_id" &&
echo '公開の更新要求が受理されました。完了を待っています。' &&
aws cloudformation wait stack-update-complete --stack-name "$stack" &&
aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].{Status:StackStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Keys:Outputs[].OutputKey}" --output json
```

途中の「未実行」は実行直前の照合結果。「受理されました」は `execute-change-set` が成功した時点の表示。[更新完了を待つ間](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/stack-update-complete.html)は出力がないことがある。最後に `UPDATE_COMPLETE`、`Phase` が `["public"]`、出力キーに `WebOrigin` があれば公開の更新が完了した。**失敗・中断時は同じ変更セットを再実行せず**、次の照会だけを実行する。待機の中断では公開停止にならない。

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].{Status:StackStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Keys:Outputs[].OutputKey}" --output json
```

### 途中で `CreateOAuth2Token` のエラーが出た場合

1. **公開・停止の実行ブロックは繰り返さない。** [AWS Sign-Inのトークン交換](https://docs.aws.amazon.com/signin/latest/APIReference/API_dataplane-signin_CreateOAuth2Token.html)で `ValidationException` が出ても、スタックの更新要求が受け付けられたかは判断できない。公開時間の目安は最初の公開操作から数え、再ログイン時に延長しない。
2. `aws login` を使っている場合は、同じターミナルCで `aws login --profile "$AWS_PROFILE" --region ap-northeast-1` を単独で実行し、ブラウザーで検証用アカウントを選ぶ。手順1のプロファイル設定を維持する。[AWS CLIの再ログイン](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)
3. 成功したら直前の `day23_check_target` と `describe-stacks` の照会ブロックだけを実行する。CLIが使えなければ、東京のCloudFormationコンソールで `sales-manager-dev` のステータス、パラメータ `Phase`、出力キーの `WebOrigin` の有無を確認する。ログインURL、アカウント番号、ARN、出力値は共有しない。
4. [スタックの状態](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html)に応じて次を判断する。

| 照会結果 | 次に行うこと |
| --- | --- |
| `UPDATE_COMPLETE`、`public`、`WebOrigin` あり | 公開済みとして扱う。時間内なら動作確認へ。終了時刻が近い場合は手順6を優先する |
| `UPDATE_COMPLETE`、`private`、`WebOrigin` なし | 非公開。公開を続ける場合は、同じ変更セットがまだ実行待ちか `day23_review_web` で再照合する。公開時間が残っていなければ見送る |
| 更新中・クリーンアップ中 | 照会だけを繰り返す。更新途中で公開入口が有効になることもある |
| ロールバック・失敗・状態と出力が不一致 | 実行を止め、イベントと公開入口の残存を確認する。特に停止処理の失敗時は公開が続いている可能性がある |

公開を試みた後、`private` のままなら同じターミナルCで次の照合だけを行う。AWS上の設定は変更しない。

```sh
source scripts/day23_aws.sh &&
day23_review_web
```

`公開用ポリシー一致（未実行）` と表示されれば、指定した変更セットが `CREATE_COMPLETE` / `AVAILABLE` で登録済みポリシーも一致している。許可された検証時間が十分に残っている場合のみ「照合済みの変更セットでWebを公開する」に戻る。エラーが出た場合は変更セットの作成や実行に進まず、手順5の変更セット照会へ戻る。

### 公開の更新がロールバックした場合

`UPDATE_ROLLBACK_COMPLETE` は[更新前の構成へ戻った状態](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/view-stack-events.html)。初回作成に失敗した `ROLLBACK_COMPLETE` の削除手順は使わない。公開に失敗した時点で変更セットは実行済み。再ログインで解決したと判断して同じ計画を繰り返さない。

ターミナルCで次を実行する。手元の `reviewed_update_id` を解除し、接続先とスタック、東京の[API Gateway v2の件数](https://docs.aws.amazon.com/cli/latest/reference/apigatewayv2/get-apis.html)、[直近の更新イベント](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-stack-events.html)を照会する。AWS上の変更は行わない。

```sh
source scripts/day23_aws.sh &&
day23_diagnose_web
```

- 公開前は `private`、`WebOrigin` なし、東京のHTTP APIとWebSocket APIは合計0件だった。3点が元に戻っているか確認する。件数が異なる場合は、対象の識別と公開範囲の確認を優先し、別のAPIを削除しない。
- [照会処理](../scripts/day23_web.py)は直近の更新で失敗したリソースを古い順に表示する。`cancelled` 以外の行で失敗した論理ID、操作、エラーの種類を確認する。`other` は自動分類できなかったことを示す。必要なら手元のCloudFormationイベントで理由を確認する。ARN、URL、ID、エラー全文は共有しない。
- 原因を直した後に再度公開する場合は、許可された時間内で検証と手動停止ができることを確認する。手順5の冒頭に戻り、[新しい変更セットを作成](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets-execute.html)して差分を照合する。既に `SalesManagerWeb` が登録済みで内容に変更がなければ、新規の権限登録を省いて `day23_review_web` で照合する。権限の修正が必要な場合は差分を確認し、許可を得るまで適用しない。

### WebStageのタグ付けが拒否された場合

今回は `WebStage CREATE_FAILED apigateway:TagResource (stages) AccessDenied` が発生した。イベントで `sales-manager-cfn-dev` の許可不足と、対象が作成時の `/apis/<API ID>/stages` であることを確認した。ロールバック完了後、東京のAPI Gateway v2が0件で旧版の `SalesManagerWeb` が登録済みの場合に限り、同じターミナルCで次の検査を行う。既に検査済みなら再実行は不要。

```sh
source scripts/day23_aws.sh &&
day23_prepare_stage_repair &&
aws cloudformation describe-type --type RESOURCE --type-name AWS::ApiGatewayV2::Stage   --region ap-northeast-1 --query Schema --output text | python3 -c 'import sys,json; s=json.load(sys.stdin); print(s["handlers"]["create"]["permissions"])' &&
aws accessanalyzer validate-policy --region ap-northeast-1   --policy-type IDENTITY_POLICY --policy-document "$stage_policy"   --query 'findings[].[findingType,issueCode,locations[].path]' --output json
```

- 旧変更セットの変数を解除する。対象アカウント、ロール、非公開状態、既存ポリシーを再確認し、登録済みの `SalesManagerWeb` に [YAMLの末尾](../infra/aws/cloudformation-web-policy.yaml)の1文を追加した結果が修正案と一致する場合だけ `stage_policy` に入れる。ここまでの操作でAWSの設定は変わらない。
- 東京の[CloudFormation定義](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-type.html)の作成権限は `apigateway:POST` と `apigateway:TagResource`。後者は実際に拒否された操作と一致した。[Access Analyzer](https://docs.aws.amazon.com/cli/latest/reference/accessanalyzer/validate-policy.html)は `Statement[7].Action`（8番目の文）だけに `ERROR / INVALID_ACTION` を返した。ローカルでも修正版をテスト用ロールに組み込むと `cfn-lint` が `W3037` を報告する。静的検査の指摘は残っている。
- この差があるため、指摘を自動で無視しない。対象を東京のステージ一覧に限った検証用の追加として許容できるか判断する。他の指摘・差分があれば中止する。指摘の解消が必要な環境では非公開を維持し、AWSサポートに確認する。アクションのワイルドカード化は行わない。

**検証担当者が上記の差と追加権限を受け入れた場合のみ**、同じターミナルCで括弧を含めて以下を1回実行する。専用ロールの `SalesManagerWeb` を[同名で更新](https://docs.aws.amazon.com/cli/latest/reference/iam/put-role-policy.html)し、再取得して照合する。ほかの2件のポリシー、スタック、公開状態は変更しない。他の担当者が同じロールを編集している間は実行しない。

```sh
(
  checked_policy="${stage_policy:?修正案の検査から再開してください}"
  source scripts/day23_aws.sh &&
  day23_prepare_stage_repair &&
  [ "$stage_policy" = "$checked_policy" ] &&
  aws iam put-role-policy --role-name sales-manager-cfn-dev     --policy-name SalesManagerWeb --policy-document "$checked_policy" &&
  day23_verify_stage_repair
)
```

最後に `SalesManagerWeb 修正版と一致（公開の再実行なし）` と表示されれば反映確認まで完了。途中で止まったら書き込みを繰り返さず、同じターミナルで `source scripts/day23_aws.sh && day23_verify_stage_repair` で照会する。非公開のまま検証を中断できる。

### 修正後に新しい公開用変更セットを作成して照合する

公開への更新がロールバックし、上記の登録内容が修正版と一致した場合に使う。手順5の冒頭の作成ブロックと二重に実行しない。ターミナルCで1回実行し、同じターミナルを維持する。専用ロールと非公開状態を再確認してから、配備済みのイメージを引き継いだ[新しい変更セット](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html)を作り、[作成完了](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/wait/change-set-create-complete.html)を待つ。IAMの更新やWebの公開は行わない。

```sh
unset reviewed_update_id update_id
source scripts/day23_aws.sh &&
day23_verify_stage_repair &&
change="public-$(date -u +%Y%m%d%H%M%S)" &&
update_id=$(aws cloudformation create-change-set   --stack-name "$stack" --change-set-name "$change" --change-set-type UPDATE   --role-arn "arn:aws:iam::${account}:role/sales-manager-cfn-dev"   --capabilities CAPABILITY_IAM --template-body file://infra/aws/template.yaml   --parameters ParameterKey=Phase,ParameterValue=public     ParameterKey=ApiDigest,UsePreviousValue=true     ParameterKey=WebDigest,UsePreviousValue=true   --query Id --output text) &&
[ -n "$update_id" ] && [ "$update_id" != None ] &&
echo '変更セットの作成を待っています。Webは非公開のままです。' &&
aws cloudformation wait change-set-create-complete   --stack-name "$stack" --change-set-name "$update_id" &&
day23_review_web
```

最後に `private → public / 追加5件・変更1件・置換なし / 公開用ポリシー一致（未実行）` が表示されたら、ここで止める。途中で止まった場合は「作成を依頼した変更セットを照会する」の照会だけを実行する。公開する場合は、当初の検証時間内に動作確認と手順6の停止ができることを確認して「照合済みの変更セットでWebを公開する」へ進む。

### 公開許可後の動作確認

公開完了の確認コマンドは `OutputKey` を指定しているため、画面には `WebOrigin` という項目名だけが表示される。公開の更新完了後、同じターミナルCで次のブロックを実行する。現在の `OutputValue` に `/login` を付けたURLが表示される。URLや認証情報、Cookieの値はチャットや記事に貼り付けない。

```sh
source scripts/day23_aws.sh &&
day23_check_target &&
web_origin=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Outputs[?OutputKey=='WebOrigin'].OutputValue | [0]" --output text) &&
[[ "$web_origin" == https://*.execute-api.ap-northeast-1.amazonaws.com ]] &&
printf '%s/login\n' "$web_origin"
```

表示されたURLをブラウザーのプライベートウィンドウで開く。手順4で作成した検証用のCognitoユーザーを使う。ログイン後はホームに移り、左メニューとログアウトボタンが表示されることを確認する。売上や商品のデータは今回のAWS環境のものを使う。次の結果を個別に記録する。

- ログイン前にメニューが見えず、保護画面への直接アクセスが拒否される。別オリジンからの書き込みも拒否される。CORSの全許可は設定しない。
- 管理者でログインし、CookieにSecure、HttpOnly、SameSite=Strictが付く。対象外のユーザーを拒否する。ログアウト後は再アクセスできない。
- 最初に商品一覧を開き、前回登録しようとした商品の有無を確認する。同じコードを重複登録しない。売上のない1日を選び、CSV出力の成功、ダウンロードしたファイルに見出しだけがあることを確認する。
- 架空のコーヒー550円と紅茶330円を登録し、各2個と1個で合計1,430円、コーヒーを1個に訂正して880円、取消後に集計対象外となることを確認する。取消前はCSVの行数と金額も確認する。
- 認証情報がログに出ていないこと、APIの直接公開経路がないことを確認する。公開経路・権限・費用に異常があれば検証を止める。

### 売上CSVの取り込みを確認する

1. 左メニューの「CSV取り込み」を開き、「取込テンプレートをダウンロード」を押す。[同じ記入済みファイル](../apps/web/public/sales-import-template.csv)も手元にある。取り込みには専用の5列を使う。集計画面から出力したCSVは列構成が異なる。
2. 商品一覧で `COFFEE` と `TEA` が有効か確認する。別のコードを登録した場合は、手元のコピーの3列目 `product_code` を有効な商品コードに置き換え、UTF-8で保存する。商品が1種類なら3明細ともそのコードを使える。単価はCSVの値を使う。
3. ファイルを選び「CSVを検証」を押す。初回の期待値は新規2売上、登録済み0売上、3明細、数量4、合計1,980円。ここまで売上は保存されない。エラーや想定外の既存データがある場合は登録を止める。
4. 検証環境に架空の売上を保存する場合のみ「確認して一括登録」を押す。「取り込み完了」から売上詳細を開き、2026年1月1日の `SAMPLE-001` が1,430円、1月2日の `SAMPLE-002` が550円と確認する。売上一覧で探す場合はこの2日間を指定する。
5. 同じCSVをもう一度「CSVを検証」で確認する。新規0売上、登録済み2売上、新規分0円が期待値。再度の一括登録は不要。

## 6. 公開停止と撤去

公開を止めるときは、公開済みスタックのイメージのダイジェストを維持したまま `private` に戻す。今回の作業は公開停止とその確認まで。スタックや保存データは削除しない。停止計画の作成許可を得てから次を実行する。手順4の初回配備用コマンドはここでは使用しない。**次のブロックは停止計画を作成するだけ。** このページ末尾の確認・実行と更新完了の確認まで行う。

```sh
unset reviewed_update_id update_id
source scripts/day23_aws.sh &&
web_target=private &&
day23_check_web_transition "$web_target" &&
role=$(aws iam get-role --role-name sales-manager-cfn-dev --query Role.Arn --output text) &&
[ "$role" = "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ] &&
change="stop-$(date -u +%Y%m%d%H%M%S)" &&
update_id=$(aws cloudformation create-change-set \
  --stack-name "$stack" --change-set-name "$change" --change-set-type UPDATE \
  --role-arn "$role" --capabilities CAPABILITY_IAM \
  --template-body file://infra/aws/template.yaml \
  --parameters ParameterKey=Phase,ParameterValue=private ParameterKey=ApiDigest,UsePreviousValue=true ParameterKey=WebDigest,UsePreviousValue=true \
  --query Id --output text)
```

下の「公開停止の変更セットを確認して反映する」で取り除く入口5件とWebFunctionの変更を照合し、許可を得た停止計画だけを反映する。外部からの疎通停止と検証ユーザーの状態を確認する。今回の運用では、公開を停止してもCognitoユーザーと専用ロールの `SalesManagerWeb` はDay 25の作業完了まで変更しない。検証環境を撤去する場合は[撤去手順](AWS_INFRASTRUCTURE.md)に従う。スタック削除時にも業務テーブル、CSVバケット、ユーザープールは残り得る。ECRのイメージ、PITR、ログ、秘密情報、残存データの扱いと継続費用を別途確認する。

手順1で作成したサービスロールはスタックの管理外にある。スタック削除の完了後、ほかに利用先がなく撤去の許可を得た場合だけ、関連ポリシーを確認して[専用ロールを削除する](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_manage_delete.html)。

### 公開停止の変更セットを確認して反映する

**手順6の公開停止専用。** 停止計画を作った同じターミナルCで実行する。

```sh
unset reviewed_update_id
[ "${web_target:-}" = private ] &&
day23_check_web_transition private &&
aws cloudformation wait change-set-create-complete \
  --stack-name "$stack" --change-set-name "${update_id:?更新用の変更セットを確認してください}" &&
aws cloudformation describe-change-set \
  --stack-name "$stack" --change-set-name "$update_id" \
  --query "{Status:Status,Execution:ExecutionStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Changes:Changes[].[ResourceChange.Action,ResourceChange.LogicalResourceId,ResourceChange.ResourceType,ResourceChange.Replacement]}" \
  --output json &&
reviewed_update_id=$update_id
```

ここで止めて、`CREATE_COMPLETE` / `AVAILABLE`、`Phase` が `["private"]`、`Remove` が `AllowWebInvoke`、`FrontDoor`、`WebIntegration`、`WebRoute`、`WebStage` の5件、`Modify` が `WebFunction` の1件で置換なしと確認する。追加や他の削除があれば中止する。照合した停止計画だけを実行する。

```sh
[ "${web_target:-}" = private ] &&
day23_check_web_transition private &&
[ -n "${reviewed_update_id:-}" ] && [ "$reviewed_update_id" = "${update_id:-}" ] &&
aws cloudformation execute-change-set \
  --stack-name "$stack" --change-set-name "$reviewed_update_id" &&
echo '公開停止の更新要求が受理されました。完了を待っています。' &&
aws cloudformation wait stack-update-complete --stack-name "$stack" &&
aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].{Status:StackStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Keys:Outputs[].OutputKey}" --output json
```

`UPDATE_COMPLETE`、`Phase` が `["private"]`、出力キーに `WebOrigin` がないことを確認する。中断時は手順5の状態照会だけを実行する。更新失敗やロールバックの際は、公開が続いている可能性がある。

### 停止後の確認

- 以前のログインURLを新しいプライベートウィンドウで開き、ログイン画面が返らないことを確認する。URLや認証情報は共有しない。
- 手順5の `day23_diagnose_web` は、直近の更新の失敗理由を調べるときに使う。APIの件数は東京リージョン全体の合計なので、別のAPIがあっても削除しない。
- [検証記録](DAY23_REVIEW.md)に、公開停止、検証ユーザーと公開用ポリシーの状態、残したリソースと料金の確認状況を分けて記録する。スタックの更新完了だけでアカウントの無効化や費用の確認まで済んだとは判断しない。

同じターミナルCで次を実行する。手順1の対象アカウントを照合した上で、設定と件数だけを読み取る。Lambdaの呼び出し、公開、ユーザーの変更、権限変更、リソースの削除は行わない。

```sh
source scripts/day23_aws.sh && day23_check_after_stop
```

| 表示 | 確認すること |
| --- | --- |
| `Api` と `Web` | 両関数のイメージとロールが一致し、関数URLがない |
| `private` | [スタックのリソース一覧](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-stack-resources.html)が手元の非公開構成16件と一致する。公開時のみの5件は残っていない |
| `Cognito` | [ユーザー一覧](https://docs.aws.amazon.com/cli/latest/reference/cognito-idp/list-users.html)からユーザー総数と有効人数だけを表示する。今回の維持期間中は検証ユーザー1人、有効1人を想定する |
| `SalesManagerWeb` | [専用ロールのインラインポリシー一覧](https://docs.aws.amazon.com/cli/latest/reference/iam/list-role-policies.html)に公開・停止用の権限が残っているか。登録が残っていても、それだけでWebの公開を意味しない |
| `SalesManagerApiUpdate` | APIの更新時だけ付与したポリシー。今回の更新後は `登録なし` が期待値 |

構成が一致しない場合は、状態の確認を優先する。Day 25の作業完了時に検証ユーザーの無効化、公開用ポリシーの解除、基盤とデータの扱いを改めて確認する。今回の維持方針に自動撤去やWeb再公開の許可は含めない。上の照会はこのスタックの検証用で、アカウント内の全リソースや請求額は確認しない。
