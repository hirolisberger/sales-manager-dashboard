# Source from the repository root in Bash or zsh. No writes to AWS or Docker.
day23_check_target() {
  local caller account_pattern='^[0-9]{12}$'
  if [[ ${stack:-} != sales-manager-dev || ${AWS_REGION:-} != ap-northeast-1 ||
        ${AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:-} != true || -z ${AWS_PROFILE:-} ||
        ! ${account:-} =~ $account_pattern ]]; then
    echo '手順1の環境設定と stack・account を確認してください。' >&2
    return 1
  fi
  caller=$(aws sts get-caller-identity --query Account --output text) || return 1
  if [[ $caller != "$account" ]]; then
    echo '接続先が確認済みのアカウントと一致しません。' >&2
    return 1
  fi
}

# Only for a new, empty service role with the trust policy from this project.
day23_prepare_foundation_policy() {
  local trust attached inline rendered
  unset foundation_policy
  day23_check_target || return 1
  trust=$(aws iam get-role --role-name sales-manager-cfn-dev \
    --query 'Role.AssumeRolePolicyDocument' --output json) || return 1
  attached=$(aws iam list-attached-role-policies --role-name sales-manager-cfn-dev \
    --query 'length(AttachedPolicies)' --output json) || return 1
  inline=$(aws iam list-role-policies --role-name sales-manager-cfn-dev \
    --query 'length(PolicyNames)' --output json) || return 1
  if [[ $attached != 0 || $inline != 0 ]]; then
    echo '既存のポリシーがあります。内容を確認し、上書きしないでください。' >&2
    return 1
  fi
  rendered=$(printf '%s' "$trust" | .tools/uv/bin/uv run --project apps/api --locked python -c '
import json, sys
from pathlib import Path
import yaml

def load(name):
    return yaml.safe_load((Path("infra/aws") / name).read_text(encoding="utf-8"))

if json.load(sys.stdin) != load("cloudformation-trust.yaml"):
    sys.exit("信頼ポリシーが一致しません。IAMの設定を手元で確認してください。")
policy = load("cloudformation-foundation-policy.yaml")
print(json.dumps(policy, separators=(",", ":")).replace("ACCOUNT_ID", sys.argv[1]))
' "$account") || return 1
  [[ -n $rendered ]] || return 1
  foundation_policy=$rendered
  echo '初回ポリシーの準備完了（未適用）'
}

# Pin the reviewed ARN locally. A failed check must not leave an older ID usable.
day23_review_foundation() {
  local row state role_arn candidate plan original
  unset day23_reviewed_id
  day23_check_target || return 1
  local id_pattern="^arn:aws:cloudformation:ap-northeast-1:${account}:changeSet/foundation-[a-zA-Z0-9-]+/[a-zA-Z0-9-]+$"
  row=$(aws cloudformation describe-stacks --stack-name "$stack" \
    --query 'Stacks[0].[StackStatus,RoleARN]' --output text) || return 1
  IFS=$'\t' read -r state role_arn <<< "$row"
  if [[ $state != REVIEW_IN_PROGRESS ]]; then
    echo 'スタックが初回の実行待ちではありません。状態を確認してください。' >&2
    return 1
  fi
  if [[ -z $role_arn || $role_arn == None ]]; then
    echo 'スタックからロールを確認できません。作成時の指定を手元で確認してください。' >&2
    return 1
  elif [[ $role_arn != "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ]]; then
    echo 'スタックのロールが想定と異なります。' >&2
    return 1
  fi
  candidate=$(aws cloudformation list-change-sets --stack-name "$stack" \
    --query 'Summaries[].ChangeSetId' --output text) || return 1
  if [[ ! $candidate =~ $id_pattern ]]; then
    echo '初回の変更セットを1件に特定できません。変更セットの一覧を確認してください。' >&2
    return 1
  fi
  if [[ $# -gt 0 && $candidate != "${1:-}" ]]; then
    echo '変更セットのIDが一致しません。実行を止めて再確認してください。' >&2
    return 1
  fi
  plan=$(aws cloudformation describe-change-set --stack-name "$stack" \
    --change-set-name "$candidate" --output json \
    --query "{Status:Status,Execution:ExecutionStatus,Phase:Parameters[?ParameterKey=='Phase'].ParameterValue,Changes:Changes[].[ResourceChange.Action,ResourceChange.LogicalResourceId,ResourceChange.ResourceType]}") || return 1
  original=$(aws cloudformation get-template --stack-name "$stack" \
    --change-set-name "$candidate" --template-stage Original \
    --query TemplateBody --output json) || return 1
  printf '%s' "$original" | .tools/uv/bin/uv run --project apps/api --locked python -c '
import json, sys, yaml
from scripts.verify_day22_infra import TEMPLATE, resources

plan = json.loads(sys.argv[1])
if (plan["Status"], plan["Execution"], plan["Phase"]) != (
    "CREATE_COMPLETE", "AVAILABLE", ["foundation"]
):
    sys.exit("変更セットの状態またはPhaseが想定と異なります。")
template = yaml.safe_load(TEMPLATE.read_text(encoding="utf-8"))
try:
    submitted = json.load(sys.stdin)
    if isinstance(submitted, str):
        submitted = yaml.safe_load(submitted)
except (ValueError, yaml.YAMLError):
    sys.exit("変更セットのテンプレートを読み取れません。")
if submitted != template:
    sys.exit("変更セットのテンプレートが手元の infra/aws/template.yaml と一致しません。")
base = resources(template, Phase="foundation")
expected = [["Add", name, item["Type"]] for name, item in base.items()]
changes = plan["Changes"] or []
if len(changes) != 10 or len(expected) != 10 or any(item not in changes for item in expected):
    sys.exit("初回の追加10件と一致しません。describe-change-set で差分を確認してください。")
for action, name, kind in sorted(changes):
    print(f"{action:<5} {name:<16} {kind}")
print("foundation / CREATE_COMPLETE / AVAILABLE / テンプレート一致 / 追加10件一致（未実行）")
' "$plan" || return 1
  day23_reviewed_id=$candidate
}

day23_prepare_ecr() {
  local expected row state api web revision
  local repo_pattern='^[a-z0-9]+([._/-][a-z0-9]+)*$'
  unset registry api_repo web_repo tag api_digest web_digest
  day23_check_target || return 1
  row=$(aws cloudformation describe-stacks --stack-name "$stack" --output text \
    --query "Stacks[0].[StackStatus, Outputs[?OutputKey=='ApiRepository'].OutputValue | [0], Outputs[?OutputKey=='WebRepository'].OutputValue | [0]]") || return 1
  IFS=$'\t' read -r state api web <<< "$row"
  if [[ $state != CREATE_COMPLETE && $state != UPDATE_COMPLETE ]]; then
    echo 'スタックが作成・更新完了になっていません。手順2で状態を確認してください。' >&2
    return 1
  fi
  expected="$account.dkr.ecr.$AWS_REGION.amazonaws.com"
  if [[ $api != "$expected/"* || $web != "$expected/"* || $api == "$web" ||
        ! ${api#*/} =~ $repo_pattern || ! ${web#*/} =~ $repo_pattern ]]; then
    echo 'ApiRepository と WebRepository の出力を確認してください。' >&2
    return 1
  fi
  revision=$(git rev-parse --short=12 HEAD) || return 1
  registry=$expected
  api_repo=$api
  web_repo=$web
  tag="day23-$revision"
  echo "送信先2件の確認完了 ($tag)"
}

# Before IAM registration the role must have only its foundation policy.
day23_prepare_private_policy() {
  unset private_policy reviewed_update_id day23_private_id
  day23_check_target || return 1
  _day23_check_private prepare "${update_id:-}" || return 1
  echo 'private / ECR 2件・テンプレート・追加6件一致 / 追加ポリシーの準備完了（未適用）'
}

# After IAM registration, recover only a unique, available private change set.
# The optional argument pins the previously inspected ID for a second check.
day23_review_private() {
  local candidate
  unset reviewed_update_id update_id day23_private_id
  day23_check_target || return 1
  candidate=$(aws cloudformation list-change-sets --stack-name "$stack" \
    --query "Summaries[?starts_with(ChangeSetName, 'private-') && Status=='CREATE_COMPLETE' && ExecutionStatus=='AVAILABLE'].ChangeSetId" \
    --output text) || return 1
  if [[ -z $candidate || $candidate == None || $candidate == *[[:space:]]* ]]; then
    echo '実行待ちのprivate変更セットを1件に特定できません。' >&2
    return 1
  fi
  if [[ $# -gt 0 && $candidate != "$1" ]]; then
    echo '確認したprivate変更セットのIDと一致しません。' >&2
    return 1
  fi
  _day23_check_private registered "$candidate" || return 1
  day23_private_id=$candidate
  echo 'foundation → private / CREATE_COMPLETE / AVAILABLE / 追加6件・ECR・テンプレート・追加ポリシー一致（未実行）'
}

_day23_check_private() {
  local mode=$1 candidate_id=$2
  local row state role_arn phase api web registry_prefix plan original trust attached inline
  local actual_api actual_web rendered installed=null
  local digest_pattern='^sha256:[0-9a-f]{64}$' tag_pattern='^day23-[0-9a-f]{12}$'
  local id_pattern="^arn:aws:cloudformation:ap-northeast-1:${account}:changeSet/private-[0-9]{14}/[a-zA-Z0-9-]+$"
  if [[ ! $candidate_id =~ $id_pattern || ! ${tag:-} =~ $tag_pattern ||
        ! ${api_digest:-} =~ $digest_pattern || ! ${web_digest:-} =~ $digest_pattern ]]; then
    echo '手順3・4と同じターミナルで変更セットID、タグ、ダイジェスト2件を確認してください。' >&2
    return 1
  fi
  row=$(aws cloudformation describe-stacks --stack-name "$stack" --output text \
    --query "Stacks[0].[StackStatus, RoleARN, Parameters[?ParameterKey=='Phase'].ParameterValue | [0], Outputs[?OutputKey=='ApiRepository'].OutputValue | [0], Outputs[?OutputKey=='WebRepository'].OutputValue | [0]]") || return 1
  IFS=$'\t' read -r state role_arn phase api web <<< "$row"
  registry_prefix="$account.dkr.ecr.$AWS_REGION.amazonaws.com/"
  if [[ $state != CREATE_COMPLETE || $phase != foundation ||
        $role_arn != "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ||
        $api != "${registry_prefix}sales-manager-dev-apiimages-"* ||
        $web != "${registry_prefix}sales-manager-dev-webimages-"* ]]; then
    echo '基盤の状態、サービスロール、ECR送信先を確認してください。' >&2
    return 1
  fi
  api=${api#*/}
  web=${web#*/}
  actual_api=$(aws ecr describe-images --repository-name "$api" --image-ids imageTag="$tag" \
    --query 'imageDetails[0].imageDigest' --output text) || return 1
  actual_web=$(aws ecr describe-images --repository-name "$web" --image-ids imageTag="$tag" \
    --query 'imageDetails[0].imageDigest' --output text) || return 1
  if [[ $actual_api != "$api_digest" || $actual_web != "$web_digest" ]]; then
    echo 'ECRのタグと手元のダイジェストが一致しません。' >&2
    return 1
  fi
  plan=$(aws cloudformation describe-change-set --stack-name "$stack" \
    --change-set-name "$candidate_id" --output json \
    --query '{Status:Status,Execution:ExecutionStatus,Parameters:Parameters,Changes:Changes[].[ResourceChange.Action,ResourceChange.LogicalResourceId,ResourceChange.ResourceType]}') || return 1
  original=$(aws cloudformation get-template --stack-name "$stack" \
    --change-set-name "$candidate_id" --template-stage Original \
    --query TemplateBody --output json) || return 1
  trust=$(aws iam get-role --role-name sales-manager-cfn-dev \
    --query 'Role.AssumeRolePolicyDocument' --output json) || return 1
  attached=$(aws iam list-attached-role-policies --role-name sales-manager-cfn-dev \
    --query 'length(AttachedPolicies)' --output json) || return 1
  inline=$(aws iam list-role-policies --role-name sales-manager-cfn-dev \
    --query 'PolicyNames' --output text) || return 1
  if [[ $attached != 0 ]]; then
    echo '専用ロールに想定外の管理ポリシーがあります。' >&2
    return 1
  fi
  if [[ $mode == registered ]]; then
    if [[ $inline != $'SalesManagerFoundation\tSalesManagerPrivate' &&
          $inline != $'SalesManagerPrivate\tSalesManagerFoundation' ]]; then
      echo '専用ロールのポリシー名が想定の2件と一致しません。' >&2
      return 1
    fi
    installed=$(aws iam get-role-policy --role-name sales-manager-cfn-dev \
      --policy-name SalesManagerPrivate --query PolicyDocument --output json) || return 1
  elif [[ $mode != prepare || $inline != SalesManagerFoundation ]]; then
    echo '専用ロールの既存権限が初回構成と異なります。上書きせず確認してください。' >&2
    return 1
  fi
  rendered=$(printf '[%s,%s,%s,%s]' "$plan" "$original" "$trust" "$installed" |
    .tools/uv/bin/uv run --project apps/api --locked python scripts/day23_private.py \
      "$account" "$api" "$web" "$api_digest" "$web_digest" "$mode") || return 1
  if [[ $mode == prepare ]]; then
    [[ -n $rendered ]] || return 1
    private_policy=$rendered
  else
    [[ $rendered == verified ]]
  fi
}

# Read-only inspection after the public entry point has been removed.
day23_check_after_stop() {
  day23_check_target || return 1
  DAY23_ACCOUNT="$account" .tools/uv/bin/uv run --project apps/api --locked python \
    scripts/day23_web.py after-stop
}

# Show only the current exposure indicators and the latest update's failures.
day23_diagnose_web() {
  unset reviewed_update_id
  day23_check_target || return 1
  .tools/uv/bin/uv run --project apps/api --locked python scripts/day23_web.py diagnose
}

# After the failed CreateStage, the previous plan is spent. Do not reuse its ID.
day23_prepare_stage_repair() {
  local proposal
  unset reviewed_update_id update_id web_policy stage_policy
  day23_check_target || return 1
  proposal=$(.tools/uv/bin/uv run --project apps/api --locked python \
    scripts/day23_web.py "$account" repair-stage) || return 1
  [[ -n $proposal ]] || return 1
  stage_policy=$proposal
  echo 'private / 東京のAPI 0件 / SalesManagerWeb 差分はステージ作成時のタグ付け1件（未適用）'
}

day23_verify_stage_repair() {
  local verified
  unset reviewed_update_id
  day23_check_target || return 1
  verified=$(.tools/uv/bin/uv run --project apps/api --locked python \
    scripts/day23_web.py "$account" verify-stage) || return 1
  [[ $verified == verified ]] || return 1
  echo 'private / SalesManagerWeb 修正版と一致（公開の再実行なし）'
}

# Publishing and taking down the public routes are separate from initial setup.
day23_check_web_transition() {
  local row state current origins apis next=${1:-}
  day23_check_target || return 1
  row=$(aws cloudformation describe-stacks --stack-name "$stack" \
    --query "Stacks[0].[StackStatus, Parameters[?ParameterKey=='Phase'].ParameterValue | [0], length(Outputs[?OutputKey=='WebOrigin'])]" \
    --output text) || return 1
  IFS=$'\t' read -r state current origins <<< "$row"
  if [[ $state == UPDATE_ROLLBACK_COMPLETE && "$current:$next" == private:public ]]; then
    # A failed publication may only be retried from the restored private stack.
    apis=$(aws apigatewayv2 get-apis --query 'length(Items)' --output json) || return 1
    if [[ $origins != 0 || $apis != 0 ]]; then
      echo '公開元の出力または東京のAPIが残っています。再作成せず確認してください。' >&2
      return 1
    fi
    return 0
  fi
  if [[ $state != UPDATE_COMPLETE ||
        ( "$current:$next" != private:public && "$current:$next" != public:private ) ]]; then
    echo '公開状態の切り替えはprivateまたはpublicへの更新完了後に限ります。' >&2
    return 1
  fi
}

# Read-only checks. Only select a plan for execution after the policy is registered.
day23_prepare_web_policy() {
  unset reviewed_update_id web_policy
  day23_check_web_transition public || return 1
  web_policy=$(.tools/uv/bin/uv run --project apps/api --locked python \
    scripts/day23_web.py "$account" "${update_id:-}" prepare) || return 1
  [[ -n $web_policy ]] || return 1
  echo 'private → public / 追加5件・変更1件・置換なし / 公開用ポリシーの準備完了（未適用）'
}

day23_review_web() {
  local verified
  unset reviewed_update_id
  day23_check_web_transition public || return 1
  verified=$(.tools/uv/bin/uv run --project apps/api --locked python \
    scripts/day23_web.py "$account" "${update_id:-}" registered) || return 1
  [[ $verified == verified ]] || return 1
  reviewed_update_id=$update_id
  echo 'private → public / 追加5件・変更1件・置換なし / 公開用ポリシー一致（未実行）'
}

# The API-only repair never selects a public or initial deployment plan.
day23_check_api_fix() {
  local image image_pattern='^sha256:[a-f0-9]{64}$'
  unset fix_image fix_tag fix_digest fix_id fix_policy reviewed_fix_id
  day23_prepare_ecr >/dev/null || return 1
  DAY23_ACCOUNT="$account" python3 scripts/day23_check_lambda.py || return 1
  image=$(docker image inspect sales-manager-api:day23-fix --format '{{.Id}}') || return 1
  [[ $image =~ $image_pattern ]] || return 1
  bash scripts/verify_day23_images.sh --api-fix || return 1
  [[ $(docker image inspect sales-manager-api:day23-fix --format '{{.Id}}') == "$image" ]] || return 1
  fix_image=$image
  fix_tag="day23-api-${image#sha256:}"
  echo 'private / 現行の2関数と手元の修正版APIを確認（未送信）'
}

day23_read_api_fix() {
  local digest pattern='^sha256:[a-f0-9]{64}$'
  unset fix_digest reviewed_fix_id
  day23_check_target || return 1
  [[ ${api_repo:-} == "$account.dkr.ecr.$AWS_REGION.amazonaws.com/sales-manager-dev-apiimages-"* &&
     ${fix_image:-} =~ $pattern && ${fix_tag:-} == "day23-api-${fix_image#sha256:}" ]] || return 1
  digest=$(aws ecr describe-images --repository-name "${api_repo#*/}" \
    --image-ids imageTag="$fix_tag" --query 'imageDetails[0].imageDigest' --output text) || return 1
  [[ $digest =~ $pattern ]] || return 1
  fix_digest=$digest
}

day23_review_api_fix() {
  local mode=${1:-} result findings
  unset reviewed_fix_id fix_policy
  [[ $mode == prepare-api || $mode == verify-api || $mode == cleanup-api ]] || return 1
  day23_read_api_fix || return 1
  result=$(.tools/uv/bin/uv run --project apps/api --locked python \
    scripts/day23_web.py "$account" "${fix_id:-}" "$fix_digest" "$mode") || return 1
  if [[ $mode == prepare-api ]]; then
    findings=$(aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY \
      --policy-document "$result" --query 'length(findings)' --output json) || return 1
    if [[ $findings != 0 ]]; then
      echo 'ポリシー検査で指摘があります。付与せずに確認してください。' >&2
      return 1
    fi
    fix_policy=$result
    echo 'private / ApiDigestのみ変更・参照確認済み・置換なし / 一時ポリシーの指摘0件（未適用）'
  elif [[ $result != verified ]]; then
    return 1
  elif [[ $mode == verify-api ]]; then
    reviewed_fix_id=$fix_id
    echo 'private / ApiDigestのみ変更・参照確認済み・置換なし / 一時ポリシー一致（未実行）'
  else
    DAY23_ACCOUNT="$account" python3 scripts/day23_check_lambda.py || return 1
    echo 'private / 修正版の配備と一時ポリシーの一致を確認'
  fi
}
