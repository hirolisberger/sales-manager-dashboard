"""Exercise the Day 23 terminal helpers with synthetic responses and no CLI."""

import json
import re
import shutil
import subprocess
import sys
from fnmatch import fnmatchcase
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
ACCOUNT = "1" * 12
PLAN_ID = f"arn:aws:cloudformation:ap-northeast-1:{ACCOUNT}:changeSet/foundation-1/id-1"
REGISTRY = f"{ACCOUNT}.dkr.ecr.ap-northeast-1.amazonaws.com"
API, WEB = f"{REGISTRY}/api", f"{REGISTRY}/web"
TEMPLATE = ROOT / "infra/aws/template.yaml"

STUB = r"""
source "$HELPERS" || exit 2
aws() {
  case "$1 $2" in
    "sts get-caller-identity") echo "$CALLER" ;;
    "iam get-role") echo "$TRUST" ;;
    "iam get-role-policy")
      [[ $4 == sales-manager-cfn-dev && $6 == SalesManagerPrivate &&
         $8 == PolicyDocument ]] || exit 2
      printf '%s\n' "$INSTALLED" ;;
    "iam list-attached-role-policies") echo "$ATTACHED" ;;
    "iam list-role-policies") echo "$INLINE" ;;
    "ecr describe-images")
      [[ $6 == imageTag=day23-abcdef123456 ]] || exit 2
      case "$4" in
        sales-manager-dev-apiimages-example) echo "$API_IMAGE" ;;
        sales-manager-dev-webimages-example) echo "$WEB_IMAGE" ;;
        *) exit 2 ;;
      esac ;;
    "cloudformation describe-stacks") printf '%s\n' "$ROW" ;;
    "apigatewayv2 get-apis") [[ $4 == 'length(Items)' ]] || exit 2; echo "$APIS" ;;
    "cloudformation list-change-sets")
      if [[ $6 == 'Summaries[].ChangeSetId' ]]; then
        printf '%s\n' "$CANDIDATES"
      else
        "$PYTHON" -c '
import jmespath, json, os, sys
print("\t".join(jmespath.search(sys.argv[1], json.loads(os.environ["LISTING"]))))
' "$6"
      fi ;;
    "cloudformation get-template")
      [[ $6 == "$CANDIDATES" && $8 == Original && ${10} == TemplateBody ]] || exit 2
      printf '%s\n' "$ORIGINAL" ;;
    "cloudformation describe-change-set")
      [[ $6 == "$CANDIDATES" ]] || exit 2
      "$PYTHON" -c '
import jmespath, json, os, sys
print(json.dumps(jmespath.search(sys.argv[1], json.loads(os.environ["PLAN"]))))
' "${10}" ;;
    *) exit 2 ;;
  esac
}
git() { echo abcdef123456; }
"""


@pytest.fixture(params=[s for s in ("bash", "zsh") if shutil.which(s)])
def terminal(request, tmp_path):
    # The helper uses the project's uv. Run only its Python argument in this venv.
    uv = tmp_path / ".tools/uv/bin/uv"
    uv.parent.mkdir(parents=True)
    uv.write_text('#!/bin/sh\nshift 5\nexec "$PYTHON" "$@"\n')
    uv.chmod(0o700)
    (tmp_path / "infra").symlink_to(ROOT / "infra", target_is_directory=True)
    (tmp_path / "scripts").symlink_to(ROOT / "scripts", target_is_directory=True)
    trust = yaml.safe_load((ROOT / "infra/aws/cloudformation-trust.yaml").read_text())

    def run(command, **overrides):
        env = dict(
            PATH="/nonexistent",
            HELPERS=str(ROOT / "scripts/day23_aws.sh"),
            PYTHON=sys.executable,
            AWS_PROFILE="test",
            AWS_REGION="ap-northeast-1",
            AWS_IGNORE_CONFIGURED_ENDPOINT_URLS="true",
            stack="sales-manager-dev",
            account=ACCOUNT,
            CALLER=ACCOUNT,
            TRUST=json.dumps(trust),
            INLINE="0",
            ATTACHED="0",
        )
        result = subprocess.run(
            [shutil.which(request.param), "-c", STUB + command],
            cwd=tmp_path,
            env=env | overrides,
            capture_output=True,
            text=True,
        )
        assert result.returncode == 0, result.stderr
        return result.stdout

    return run


@pytest.mark.parametrize("case", ["ok", "findings", "wrong_plan", "push_failed"])
def test_api_only_runbook(terminal, tmp_path, case):
    """Run the documented shell blocks without real CLI, Docker or network access."""
    blocks = re.findall(
        r"```sh\n(.*?)\n```", (ROOT / "docs/DAY23_API_UPDATE.md").read_text(), re.S
    )
    assert len(blocks) == 9
    (tmp_path / ".tools/uv/bin/uv").write_text(
        r"""#!/bin/sh
test "$6" = scripts/day23_web.py && test "$7" = "$account" || exit 1
test "$9" = "$API_IMAGE" || exit 1
case "${10}" in
  prepare-api) echo '{}' ;;
  verify-api) test "$8" = "$PLAN" && echo verified ;;
  cleanup-api) echo verified ;;
  *) exit 1 ;;
esac
"""
    )
    stubs = r"""
python3() { [[ $1 == scripts/day23_check_lambda.py && $# == 1 ]] || exit 3; }
bash() { [[ $1 == scripts/verify_day23_images.sh && $2 == --api-fix ]] || exit 3; }
date() { echo 20261221090000; }
docker() {
  case $1 in
    image) echo "$IMAGE" ;;
    login) read -r value && [[ $value == dummy ]] ;;
    tag) [[ $2 == "$IMAGE" && $3 == "$API:day23-api-${IMAGE#sha256:}" ]] ;;
    push) [[ $2 == "$API:day23-api-${IMAGE#sha256:}" && $CASE != push_failed ]] ;;
    *) exit 3 ;;
  esac
}
aws() {
  case "$1 $2" in
    "sts get-caller-identity") echo "$CALLER" ;;
    "cloudformation describe-stacks") printf '%s\n' "$ROW" ;;
    "ecr get-login-password") echo dummy ;;
    "ecr describe-images")
      [[ $4 == "${API#*/}" && $6 == "imageTag=day23-api-${IMAGE#sha256:}" ]] &&
      echo "$API_IMAGE" ;;
    "iam get-role") echo "arn:aws:iam::${account}:role/sales-manager-cfn-dev" ;;
    "cloudformation create-change-set")
      [[ $4 == "$stack" && $6 == api-fix-20261221090000 &&
         $9 == --use-previous-template &&
         ${15} == ParameterKey=Phase,UsePreviousValue=true &&
         ${16} == ParameterKey=ApiDigest,ParameterValue="$API_IMAGE" &&
         ${17} == ParameterKey=WebDigest,UsePreviousValue=true ]] && echo "$PLAN" ;;
    "cloudformation wait") [[ $5 == "$stack" ]] ;;
    "accessanalyzer validate-policy")
      if [[ $CASE == findings ]]; then echo 1; else echo 0; fi ;;
    "iam put-role-policy")
      [[ $4 == sales-manager-cfn-dev && $6 == SalesManagerApiUpdate &&
         $8 == '{}' ]] && echo PUT ;;
    "cloudformation execute-change-set")
      [[ $4 == "$stack" && $6 == "$PLAN" ]] && echo EXECUTE ;;
    "iam delete-role-policy")
      [[ $4 == sales-manager-cfn-dev && $6 == SalesManagerApiUpdate ]] && echo DELETE ;;
    "iam list-role-policies") echo false ;;
    *) exit 3 ;;
  esac
}
"""
    stop = {"findings": 4, "wrong_plan": 6, "push_failed": 1}.get(case)
    commands = []
    for index, block in enumerate(blocks):
        if case == "wrong_plan" and index == stop:
            commands.append("reviewed_fix_id=other")
        commands.append(
            "{\n"
            + block
            + "\n}"
            + (" && exit 4 || :" if index == stop else " || exit 5")
        )
        if index == stop:
            break
    api = f"{REGISTRY}/sales-manager-dev-apiimages-example"
    output = terminal(
        stubs + "\n".join(commands),
        CASE=case,
        IMAGE="sha256:" + "a" * 64,
        API_IMAGE="sha256:" + "b" * 64,
        PLAN="example",
        API=api,
        ROW=f"UPDATE_COMPLETE\t{api}\t{WEB}",
    )
    assert ("PUT" in output) == (case in {"ok", "wrong_plan"})
    assert ("EXECUTE" in output) == (case == "ok")
    assert ("DELETE" in output) == (case == "ok")


def test_initial_policy(terminal):
    output = terminal('day23_prepare_foundation_policy && echo "$foundation_policy"')
    rendered = output.splitlines()[-1]
    assert "ACCOUNT_ID" not in rendered and ACCOUNT in rendered
    statements = json.loads(rendered)["Statement"]
    actions = set()
    for statement in statements:
        permissions = statement["Action"]
        actions.update([permissions] if isinstance(permissions, str) else permissions)
        if statement["Resource"] == "*":
            assert statement["Sid"] in {"CreatePool", "GenerateKey"}
            assert statement["Condition"]["StringEquals"]["aws:RequestedRegion"]
    assert {a.split(":")[0] for a in actions} == {
        "s3",
        "cognito-idp",
        "secretsmanager",
        "dynamodb",
        "ecr",
    }
    assert not actions & {"secretsmanager:GetSecretValue", "ecr:PutImage"}
    assert all("*" not in a for a in actions)


def test_cursor_secret_name_matches_foundation_policy(terminal):
    template = yaml.safe_load(TEMPLATE.read_text())
    props = template["Resources"]["CursorKey"]["Properties"]
    name = props["Name"]["Fn::Sub"].replace("${AWS::StackName}", "sales-manager-dev")
    policy = json.loads(
        terminal(
            'day23_prepare_foundation_policy && echo "$foundation_policy"'
        ).splitlines()[-1]
    )
    rule = next(s for s in policy["Statement"] if s["Sid"] == "CursorKey")
    assert rule["Effect"] == "Allow" and "secretsmanager:CreateSecret" in rule["Action"]
    prefix = f"arn:aws:secretsmanager:ap-northeast-1:{ACCOUNT}:secret:"
    assert rule["Resource"] == prefix + "sales-manager-dev-CursorKey-*"
    # Secrets Manager appends six random characters to the ARN.
    assert fnmatchcase(prefix + name + "-Ab12Cd", rule["Resource"])
    for other in ("CursorKey-example", "other-CursorKey-signing"):
        assert not fnmatchcase(prefix + other + "-Ab12Cd", rule["Resource"])


@pytest.mark.parametrize(
    "settings", [{"TRUST": "{}"}, {"ATTACHED": "1"}, {"INLINE": "1"}]
)
def test_refuse_unexpected_role(terminal, settings):
    terminal(
        """
        foundation_policy=stale
        if day23_prepare_foundation_policy; then exit 1; fi
        [[ -z $foundation_policy ]]
        """,
        **settings,
    )


@pytest.fixture
def foundation():
    template = yaml.safe_load(TEMPLATE.read_text())
    return {
        "Status": "CREATE_COMPLETE",
        "ExecutionStatus": "AVAILABLE",
        "Parameters": [{"ParameterKey": "Phase", "ParameterValue": "foundation"}],
        "Changes": [
            {
                "ResourceChange": {
                    "Action": "Add",
                    "LogicalResourceId": name,
                    "ResourceType": item["Type"],
                }
            }
            for name, item in reversed(template["Resources"].items())
            if "Condition" not in item
        ],
    }


def review(terminal, plan, success=True, **overrides):
    command = (
        'day23_review_foundation "$EXPECTED" && [[ $day23_reviewed_id == "$EXPECTED" ]]'
    )
    if not success:
        command = """
        day23_reviewed_id=stale
        if day23_review_foundation "$EXPECTED"; then exit 1; fi
        [[ -z $day23_reviewed_id ]]
        """
    settings = {
        "ROW": f"REVIEW_IN_PROGRESS\tarn:aws:iam::{ACCOUNT}:role/sales-manager-cfn-dev",
        "CANDIDATES": PLAN_ID,
        "EXPECTED": PLAN_ID,
        "PLAN": json.dumps(plan),
        "ORIGINAL": json.dumps(TEMPLATE.read_text()),
    }
    result = terminal(command, **(settings | overrides))
    assert ACCOUNT not in result and "arn:" not in result
    return result


def test_foundation_plan(terminal, foundation):
    result = review(terminal, foundation)
    assert "追加10件一致" in result and result.count("Add ") == 10
    assert "CursorKey" in result and "AWS::SecretsManager::Secret" in result


def test_change_set_original_template_object(terminal, foundation):
    body = json.dumps(yaml.safe_load(TEMPLATE.read_text()))
    assert "テンプレート一致" in review(terminal, foundation, ORIGINAL=body)


def test_refuse_pre_fix_template_despite_same_ten_additions(terminal, foundation):
    previous = yaml.safe_load(TEMPLATE.read_text())
    del previous["Resources"]["CursorKey"]["Properties"]["Name"]
    review(terminal, foundation, False, ORIGINAL=json.dumps(previous))


@pytest.mark.parametrize(
    "settings",
    [
        {"CANDIDATES": f"{PLAN_ID}\t{PLAN_ID}-other"},
        {"CANDIDATES": ""},
        {"CANDIDATES": PLAN_ID.replace("foundation-", "public-")},
        {"CANDIDATES": PLAN_ID.replace(ACCOUNT, "2" * 12)},
        {"EXPECTED": PLAN_ID + "-different"},
        {"EXPECTED": ""},
        {"ROW": "REVIEW_IN_PROGRESS\tNone"},
        {"ROW": "CREATE_COMPLETE\tNone"},
        {"ROW": "REVIEW_IN_PROGRESS\tarn:aws:iam::example:role/other"},
    ],
)
def test_refuse_unexpected_stack(terminal, foundation, settings):
    review(terminal, foundation, False, **settings)


@pytest.mark.parametrize(
    "mismatch", ["phase", "unavailable", "remove", "type", "duplicate"]
)
def test_refuse_different_plan(terminal, foundation, mismatch):
    changes = foundation["Changes"]
    if mismatch == "phase":
        foundation["Parameters"][0]["ParameterValue"] = "public"
    elif mismatch == "unavailable":
        foundation["ExecutionStatus"] = "OBSOLETE"
    elif mismatch == "remove":
        changes[0]["ResourceChange"]["Action"] = "Remove"
    elif mismatch == "type":
        changes[0]["ResourceChange"]["ResourceType"] = "AWS::Lambda::Function"
    else:
        changes[0] = changes[1]
    review(terminal, foundation, False)


@pytest.mark.parametrize("state", ["CREATE_COMPLETE", "UPDATE_COMPLETE"])
def test_complete_stack(terminal, state):
    output = terminal(
        'day23_prepare_ecr && echo "$registry $api_repo $web_repo $tag"',
        ROW=f"{state}\t{API}\t{WEB}",
    )
    assert output.splitlines()[-1] == f"{REGISTRY} {API} {WEB} day23-abcdef123456"


@pytest.mark.parametrize(
    "settings",
    [
        {"ROW": "REVIEW_IN_PROGRESS\tNone\tNone"},
        {"ROW": f"CREATE_IN_PROGRESS\t{API}\t{WEB}"},
        {"ROW": f"CREATE_COMPLETE\tNone\t{WEB}"},
        {"ROW": f"CREATE_COMPLETE\t{API}\tNone"},
        {"ROW": f"CREATE_COMPLETE\t{API}\t{API}"},
        {"ROW": f"CREATE_COMPLETE\texample.com/api\t{WEB}"},
        {"ROW": f"CREATE_COMPLETE\t{API}\t{WEB}:invalid"},
        {"CALLER": "2" * 12},
        {"AWS_REGION": "us-east-1"},
    ],
)
def test_invalid_destination_clears_previous_values(terminal, settings):
    terminal(
        """
        registry=old api_repo=None web_repo=None tag=old api_digest=old web_digest=old
        if day23_prepare_ecr; then exit 1; fi
        [[ -z "$registry$api_repo$web_repo$tag$api_digest$web_digest" ]]
        """,
        **({"ROW": f"CREATE_COMPLETE\t{API}\t{WEB}"} | settings),
    )


@pytest.fixture
def private_settings():
    plan_id = PLAN_ID.replace("foundation-1", "private-20261220010000")
    role = f"arn:aws:iam::{ACCOUNT}:role/sales-manager-cfn-dev"
    api = f"{REGISTRY}/sales-manager-dev-apiimages-example"
    web = f"{REGISTRY}/sales-manager-dev-webimages-example"
    params = dict(
        Phase="private", ApiDigest="sha256:" + "a" * 64, WebDigest="sha256:" + "b" * 64
    )
    changes = []
    for name, item in yaml.safe_load(TEMPLATE.read_text())["Resources"].items():
        if item.get("Condition") == "RunApp":
            changes.append(
                dict(
                    ResourceChange=dict(
                        Action="Add", LogicalResourceId=name, ResourceType=item["Type"]
                    )
                )
            )
    plan = {
        "Status": "CREATE_COMPLETE",
        "ExecutionStatus": "AVAILABLE",
        "Parameters": [
            dict(ParameterKey=key, ParameterValue=value)
            for key, value in params.items()
        ],
        "Changes": changes,
    }
    return dict(
        update_id=plan_id,
        CANDIDATES=plan_id,
        INLINE="SalesManagerFoundation",
        tag="day23-abcdef123456",
        api_digest=params["ApiDigest"],
        web_digest=params["WebDigest"],
        API_IMAGE=params["ApiDigest"],
        WEB_IMAGE=params["WebDigest"],
        ROW=f"CREATE_COMPLETE\t{role}\tfoundation\t{api}\t{web}",
        PLAN=json.dumps(plan),
        ORIGINAL=json.dumps(TEMPLATE.read_text()),
    )


def test_private_policy(terminal, private_settings):
    output = terminal(
        """
        reviewed_update_id=old
        day23_prepare_private_policy && [[ -z $reviewed_update_id ]] &&
          echo "$private_policy"
        """,
        **private_settings,
    )
    summary, rendered = output.splitlines()
    assert "追加6件一致" in summary and "未適用" in summary
    assert ACCOUNT not in summary and "sha256:" not in summary
    policy = json.loads(rendered)
    rules = {s["Sid"]: s for s in policy["Statement"]}
    assert all(s["Effect"] == "Allow" for s in rules.values())
    assert rules["ReadApplicationImages"]["Resource"] == [
        f"arn:aws:ecr:ap-northeast-1:{ACCOUNT}:repository/sales-manager-dev-{k}images-example"
        for k in ("api", "web")
    ]
    roles = [
        f"arn:aws:iam::{ACCOUNT}:role/sales-manager-dev/sales-manager-dev-{k}Role-*"
        for k in ("Api", "Web")
    ]
    assert rules["ManageExecutionRoles"]["Resource"] == roles
    passed = rules["PassExecutionRolesToLambda"]
    assert passed["Resource"] == roles and passed["Action"] == "iam:PassRole"
    assert passed["Condition"] == {
        "StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}
    }
    for sid, rule in rules.items():
        actions = rule["Action"]
        for action in actions if isinstance(actions, list) else [actions]:
            assert "*" not in action
            assert action.split(":")[0] in {"iam", "lambda", "logs", "ecr"}
            assert action not in {
                "iam:AttachRolePolicy",
                "iam:UpdateAssumeRolePolicy",
                "lambda:AddPermission",
                "lambda:CreateFunctionUrlConfig",
                "lambda:InvokeFunction",
                "ecr:PutImage",
                "logs:GetLogEvents",
            }
            if rule["Resource"] == "*":
                assert sid == "DescribeLogConfiguration"
                assert action.startswith("logs:Describe")
                assert (
                    rule["Condition"]["StringEquals"]["aws:RequestedRegion"]
                    == "ap-northeast-1"
                )


@pytest.mark.parametrize(
    "mismatch",
    [
        "update_id",
        "tag",
        "API_IMAGE",
        "WEB_IMAGE",
        "ROW",
        "TRUST",
        "ATTACHED",
        "INLINE",
        "ORIGINAL",
        "phase",
        "digest",
        "unavailable",
        "remove",
        "duplicate",
    ],
)
def test_private_policy_stops_on_mismatch(terminal, private_settings, mismatch):
    settings = private_settings
    plan = json.loads(settings["PLAN"])
    if mismatch == "phase":
        plan["Parameters"][0]["ParameterValue"] = "public"
    elif mismatch == "digest":
        plan["Parameters"][1]["ParameterValue"] = settings["WEB_IMAGE"]
    elif mismatch == "unavailable":
        plan["ExecutionStatus"] = "OBSOLETE"
    elif mismatch == "remove":
        plan["Changes"][0]["ResourceChange"]["Action"] = "Remove"
    elif mismatch == "duplicate":
        plan["Changes"][0] = plan["Changes"][1]
    else:
        settings[mismatch] = {
            "INLINE": "SalesManagerFoundation\tSalesManagerPrivate",
            "ATTACHED": "1",
            "TRUST": "{}",
            "ORIGINAL": "{}",
        }.get(mismatch, "None")
    settings["PLAN"] = json.dumps(plan)
    output = terminal(
        """
        reviewed_update_id=old private_policy=stale
        if day23_prepare_private_policy; then exit 1; fi
        [[ -z $reviewed_update_id && -z $private_policy ]]
        """,
        **settings,
    )
    assert not output


@pytest.fixture
def registered(terminal, private_settings):
    policy = terminal(
        'day23_prepare_private_policy && echo "$private_policy"', **private_settings
    ).splitlines()[-1]
    private = private_settings["CANDIDATES"]
    public = private.replace("private-", "public-")
    listing = [
        dict(
            ChangeSetName=value.split("/")[-2],
            ChangeSetId=value,
            Status="CREATE_COMPLETE",
            ExecutionStatus="AVAILABLE",
        )
        for value in (public, private)
    ]
    return private_settings | dict(
        update_id=public,
        reviewed_update_id=public,
        day23_private_id=public,
        INSTALLED=policy,
        INLINE="SalesManagerPrivate\tSalesManagerFoundation",
        LISTING=json.dumps({"Summaries": listing}),
    )


def test_recover_only_private_plan_and_pin_id(terminal, registered):
    output = terminal(
        """
        day23_review_private && [[ -z "$update_id$reviewed_update_id" ]] &&
        [[ $day23_private_id == "$CANDIDATES" ]] &&
        day23_review_private "$day23_private_id" &&
        [[ $day23_private_id == "$CANDIDATES" ]]
        """,
        **registered,
    )
    assert output.count("追加6件") == 2
    assert ACCOUNT not in output and "sha256:" not in output


@pytest.mark.parametrize(
    "problem",
    [
        "missing",
        "multiple",
        "obsolete",
        "id",
        "policy",
        "names",
        "phase",
        "eleven",
        "stack",
    ],
)
def test_private_recovery_fails_closed(terminal, registered, problem):
    plans = json.loads(registered["LISTING"])["Summaries"]
    detail = json.loads(registered["PLAN"])
    arg = ""
    if problem == "missing":
        plans.pop()
    elif problem == "multiple":
        plans.append(plans[-1])
    elif problem == "obsolete":
        plans[-1]["ExecutionStatus"] = "OBSOLETE"
    elif problem == "id":
        arg = ' "$day23_private_id"'
    elif problem == "policy":
        registered["INSTALLED"] = "{}"
    elif problem == "names":
        registered["INLINE"] = "SalesManagerFoundation"
    elif problem == "phase":
        detail["Parameters"][0]["ParameterValue"] = "public"
    elif problem == "eleven":
        detail["Changes"].extend(detail["Changes"][:5])
    elif problem == "stack":
        registered["ROW"] = registered["ROW"].replace("foundation", "private")
    registered.update(LISTING=json.dumps({"Summaries": plans}), PLAN=json.dumps(detail))
    result = terminal(
        f"if day23_review_private{arg}; then exit 1; fi\n"
        '[[ -z "$update_id$reviewed_update_id$day23_private_id" ]]',
        **registered,
    )
    assert result == ""


@pytest.mark.parametrize(
    ("current", "target", "ok"),
    [
        ("CREATE_COMPLETE\tfoundation", "public", False),
        ("UPDATE_IN_PROGRESS\tprivate", "public", False),
        ("UPDATE_COMPLETE\tprivate", "public", True),
        ("UPDATE_COMPLETE\tpublic", "private", True),
        ("UPDATE_COMPLETE\tprivate", "private", False),
    ],
)
def test_web_transition(terminal, current, target, ok):
    terminal(("" if ok else "! ") + "day23_check_web_transition " + target, ROW=current)


@pytest.mark.parametrize(
    ("current", "apis", "ok"),
    [
        ("UPDATE_ROLLBACK_COMPLETE\tprivate\t0", "0", True),
        ("UPDATE_ROLLBACK_COMPLETE\tprivate\t0", "1", False),
        ("UPDATE_ROLLBACK_COMPLETE\tprivate\t1", "0", False),
        ("UPDATE_ROLLBACK_COMPLETE\tprivate", "0", False),
        ("UPDATE_ROLLBACK_COMPLETE\tpublic\t1", "0", False),
        ("UPDATE_ROLLBACK_FAILED\tprivate\t0", "0", False),
        ("UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS\tprivate\t0", "0", False),
    ],
)
def test_retry_after_failed_publication(terminal, current, apis, ok):
    terminal(
        ("" if ok else "! ") + "day23_check_web_transition public",
        ROW=current,
        APIS=apis,
    )
