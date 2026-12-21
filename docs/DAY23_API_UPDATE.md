# Day 23の修正版APIを非公開のまま配備する

商品登録とCSV出力で認証後に503が返る問題の修正版を、東京の `sales-manager-dev` に反映する手順。検証担当者がリポジトリ直下の **ターミナルC** で、ブロックごとに結果を確認しながら進める。初回構築やWebの再公開は行わない。既存のテーブルや検証ユーザーは残す。

**2026-12-21に手順6まで完了。** 検証担当者が非公開のまま修正版APIを配備し、今回だけの `SalesManagerApiUpdate` を解除した。最後の照会結果は `false`。この手順を繰り返す必要はない。その後、[実環境手順の手順5・6](DAY23_AWS.md)で商品登録とCSV出力を再検証し、Webの公開を停止した。

## 1. 現状と修正版を確認する

Docker Desktopを起動する。同じターミナルで[実環境手順の手順1](DAY23_AWS.md)の設定が有効なら、次のブロックだけでよい。新しいターミナルの場合は手順1でプロファイルと東京リージョンを設定し、表示したアカウントと利用者を手元で照合してから `stack=sales-manager-dev` と `account=$(aws sts get-caller-identity --query Account --output text)` を実行する。認証が切れたら手順1で再ログインする。

```sh
source scripts/day23_aws.sh &&
day23_check_api_fix
```

AWS側は読み取りだけ。現在のスタックが `UPDATE_COMPLETE / private` であること、両関数の状態・ダイジェスト・ロールと関数URLの有無を確認する。次に手元の `sales-manager-api:day23-fix` を外部通信なしで起動し、APIのPythonファイルと起動条件を照合する。イメージがなければ[ローカル検証の手順5](DAY23_COMMANDS.md)の修正版ビルドへ戻る。

最後に `private / 現行の2関数と手元の修正版APIを確認（未送信）` が出たらここで止める。共有するのは判定結果だけ。実アカウントの識別子、URL、ログ全文や認証情報は不要。

## 2. 送信を許可した場合のみAPIイメージを1件追加する

ECR保存料などが発生し得る。送信元は手順1で照合したイメージID。タグはイメージIDから作る。既存タグの上書きやWebの送信はしない。Dockerの認証にはOSの資格情報ストアを使う。

```sh
day23_check_target && (
  set -o pipefail
  [ "$registry" = "$account.dkr.ecr.$AWS_REGION.amazonaws.com" ] &&
  [[ "$api_repo" == "$registry/sales-manager-dev-apiimages-"* ]] &&
  [ "$fix_image" = "$(docker image inspect sales-manager-api:day23-fix --format '{{.Id}}')" ] &&
  aws ecr get-login-password | docker login --username AWS --password-stdin "$registry" &&
  docker tag "${fix_image:?手順1を確認してください}" "$api_repo:$fix_tag" &&
  docker push "$api_repo:$fix_tag"
)
```

送信結果の `digest` と次の照会結果を手元で照合する。すでに送信済みなら再送せず照会する。今回専用にログインした場合は `docker logout "$registry"` で終了する。

```sh
day23_read_api_fix && printf '%s\n' "$fix_digest"
```

## 3. 許可を得て変更セットを作成し、差分と権限を検査する

前のテンプレート・非公開状態・Webイメージを維持する。変更するパラメーターは `ApiDigest` だけ。[変更セット作成](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html)ではまだ関数は更新されない。

```sh
unset fix_id reviewed_fix_id fix_policy
day23_check_target &&
role=$(aws iam get-role --role-name sales-manager-cfn-dev --query Role.Arn --output text) &&
[ "$role" = "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ] &&
fix_id=$(aws cloudformation create-change-set \
  --stack-name "$stack" --change-set-name "api-fix-$(date -u +%Y%m%d%H%M%S)" \
  --change-set-type UPDATE --use-previous-template --role-arn "$role" --capabilities CAPABILITY_IAM \
  --parameters ParameterKey=Phase,UsePreviousValue=true ParameterKey=ApiDigest,ParameterValue="${fix_digest:?手順2で確認してください}" ParameterKey=WebDigest,UsePreviousValue=true \
  --query Id --output text)
```

次は照会とポリシー案の検査。作成済みならこちらから再開する。

```sh
day23_check_target &&
aws cloudformation wait change-set-create-complete --stack-name "$stack" \
  --change-set-name "${fix_id:?変更セットIDを確認してください}" &&
day23_review_api_fix prepare-api
```

`private / ApiDigestのみ変更・参照確認済み・置換なし / 一時ポリシーの指摘0件（未適用）` で止める。検査では ECR、テンプレート、計画のID・差分、東京のAPI数、専用ロールの構成を確認する。指摘が出たら適用しない。

### 変更したパラメーターが1つでも3件表示される理由

今回の変更セットは次の3件。全て `Modify`、`Replacement=False`、範囲は `Properties` で、各明細の `RequiresRecreation` は `Never` だった。

| リソース | 項目 | 変更元 |
| --- | --- | --- |
| `ApiFunction` | `Code` | `ApiDigest` のパラメーター参照（Static）と同じ項目の `DirectModification`（Dynamic） |
| `WebFunction` | `Environment` と `Role` | 順に `ApiFunction.Arn`、`WebRole.Arn` の属性参照（Dynamic） |
| `WebRole` | `Policies` | `ApiFunction.Arn` の属性参照（Dynamic） |

[パラメーター変更の例](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets-samples.html)のように、1つのパラメーター変更に複数の明細が出る。Web側の2件は実行時に参照値を評価する予定で、WebイメージやIAM権限を直接編集する明細はない。

検査では配備中・変更セット・手元のテンプレートを照合し、変わるパラメーターが `ApiDigest` だけであることを確かめる。上記の3件、または参照の再評価が列挙されない場合の `ApiFunction` 単独の計画を対象に、順序に依存せず全明細を照合する。Web側の直接変更、別の参照先、欠落、重複、置換の可能性がある計画では停止する。

### 差分の検査で停止したとき

旧版は `ApiFunction` の1件だけを想定していたため、上の3件でも停止した。更新は未実行。**IAMの付与や変更セットの実行には進まない。** 変更セットIDが残るターミナルCで `source scripts/day23_aws.sh && day23_review_api_fix prepare-api` を実行すれば、既存の計画を再照合できる。変更セットの作り直しやイメージの再送は不要。

不一致の場合は `CloudFormationの変更予定` から下を確認する。先頭は操作、論理ID、種類、置換の有無、変更範囲。字下げした行には対象属性、プロパティ、再作成の要否、変更元の種類、評価時期、原因の順に表示する。未知の値は `other`、未指定は `-` にする。アカウント番号、物理ID、設定値やイベント全文は共有しない。

AWSの[差分の詳細](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChangeDetail.html)で `Dynamic` は実行時に評価する項目を表す。これだけで変更が無害とは判断せず、対象と変更元、置換の有無を確認する。

## 4. 更新権限の追加を許可した場合のみ登録する

初回用ロールにはAPIの更新権限がない。[CloudFormationのLambda更新](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-lambda-function.html)に合わせ、[一時ポリシー](../infra/aws/cloudformation-api-update-policy.yaml)は `sales-manager-dev-api` のコード更新と設定更新だけを対象にする。追加先はCloudFormationの専用ロールで、アプリのDynamoDB・S3権限は変えない。今回だけの `SalesManagerApiUpdate` が存在すれば上書きしない。

```sh
(
  checked="${fix_policy:?手順3の検査から再開してください}"
  day23_review_api_fix prepare-api &&
  [ "$checked" = "$fix_policy" ] &&
  aws iam put-role-policy --role-name sales-manager-cfn-dev \
    --policy-name SalesManagerApiUpdate --policy-document "$checked"
) &&
day23_review_api_fix verify-api
```

登録直後の照合に失敗したら `day23_review_api_fix verify-api` だけを再試行する。`一時ポリシー一致（未実行）` まで確認する。

## 5. 変更セットの実行を許可した場合のみ更新する

`fix_id` は公開用の `update_id` と別に保持する。照合済みの同じ変更セットを再検査してから実行する。

```sh
(
  checked="${reviewed_fix_id:?手順4の照合から再開してください}"
  day23_review_api_fix verify-api &&
  [ "$checked" = "$reviewed_fix_id" ] &&
  aws cloudformation execute-change-set --stack-name "$stack" --change-set-name "$checked" &&
  aws cloudformation wait stack-update-complete --stack-name "$stack"
)
```

待機失敗や中断時は実行を繰り返さず、`day23_diagnose_web` で状態を確認する。ロールバック中に権限を外さない。完了後に次を実行し、両関数とも `Active / Successful` で、修正版の配備と一時ポリシーの一致が表示されることを確認する。

```sh
day23_review_api_fix cleanup-api
```

## 6. 一時権限の解除を許可した場合のみ実行する

`day23_review_api_fix cleanup-api` は配備と一時ポリシーの照合だけを行う。成功した場合に限り、[delete-role-policy](https://docs.aws.amazon.com/cli/latest/reference/iam/delete-role-policy.html) で手順4で追加した `SalesManagerApiUpdate` だけを解除する。最後の [list-role-policies](https://docs.aws.amazon.com/cli/latest/reference/iam/list-role-policies.html) で `false` が出れば対象は一覧にない。削除後の照会で `true` やエラーが出た場合は、末尾の `aws iam list-role-policies` からの2行だけを再実行する。

```sh
day23_review_api_fix cleanup-api &&
aws iam delete-role-policy --role-name sales-manager-cfn-dev --policy-name SalesManagerApiUpdate &&
aws iam list-role-policies --role-name sales-manager-cfn-dev \
  --query "contains(PolicyNames, 'SalesManagerApiUpdate')" --output json
```

ここまでWebは非公開。旧版で失敗した商品は登録済みかを一覧で確かめてから再入力する。前回の公開許可は終了している。ブラウザーでの再検証は新たに公開時間と停止担当を確認し、[実環境手順の手順5と6](DAY23_AWS.md)に従う。登録済みの公開用ポリシーを再登録する必要はない。期間内に売上がない場合も、CSVは見出しだけでダウンロードできることを確認する。
