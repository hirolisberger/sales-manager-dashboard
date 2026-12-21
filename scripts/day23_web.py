"""Check plans starting from the private stack and render policies. No AWS writes."""

import json
import re
import sys
from urllib.parse import unquote

import yaml
from day23_check_lambda import REGION, RESPONSE_ERRORS, STACK, aws, check_deployment
from verify_day22_infra import SAMPLES, TEMPLATE, changes, resources

ROLE = "sales-manager-cfn-dev"
POLICY_NAME = "SalesManagerWeb"
CHECK_ERRORS = RESPONSE_ERRORS + (yaml.YAMLError,)


def load(name):
    return yaml.safe_load((TEMPLATE.parent / name).read_text(encoding="utf-8"))


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def diagnose():
    """Print a short report without output values, raw event messages or IDs."""
    target = ("--stack-name", STACK)
    state, phase, origins = aws(
        "cloudformation",
        "describe-stacks",
        *target,
        query="Stacks[0].[StackStatus, Parameters[?ParameterKey=='Phase']"
        ".ParameterValue | [0], length(Outputs[?OutputKey=='WebOrigin'])]",
    )
    require(
        phase in {"foundation", "private", "public"}
        and re.fullmatch("[A-Z_]+", state)
        and type(origins) is int,
        "スタックの状態を手元で確認してください。",
    )
    print(f"{state} / {phase} / WebOrigin {origins}件")
    count = aws("apigatewayv2", "get-apis", query="length(Items)")
    require(type(count) is int, "東京のAPI数を確認できません。")
    print(f"東京のAPI Gateway v2 {count}件")
    events = aws(
        "cloudformation",
        "describe-stack-events",
        *target,
        query="StackEvents[].[LogicalResourceId,ResourceType,ResourceStatus,"
        "ResourceStatusReason]",
    )
    known = load("template.yaml")["Resources"]
    failures = []
    for name, kind, status, reason in events:
        if kind == "AWS::CloudFormation::Stack" and status == "UPDATE_IN_PROGRESS":
            break
        if status not in {"CREATE_FAILED", "UPDATE_FAILED", "DELETE_FAILED"}:
            continue
        reason = reason or ""
        action = re.search(r"perform:\s*([a-z0-9-]+:[A-Za-z0-9]+)\b", reason)
        code = re.search(r"HandlerErrorCode:\s*([A-Za-z]+)\b", reason)
        cause = "cancelled" if "cancel" in reason.lower() else "other"
        if action:
            cause = action[1]
            if cause.startswith("apigateway:"):
                # Only report known resource categories, never a physical path.
                for part in ("tags", "stages", "integrations", "routes", "apis"):
                    if re.search(rf"/{part}\b", reason):
                        cause += f" ({part})"
                        break
        failures.append(
            (
                name if name in known else "other",
                status,
                cause,
                code[1] if code else "-",
            )
        )
    else:
        raise SystemExit("直近のスタック更新の開始を特定できません。")
    if not failures:
        print("直近の更新に失敗イベントはありません。")
    for row in reversed(failures):
        print(*row)


def after_stop():
    """Check the private stack and report counts only. Never invoke a function."""
    outputs = check_deployment()
    pool = outputs["UserPoolId"]
    require(
        re.fullmatch(rf"{REGION}_[a-zA-Z0-9]+", pool),
        "検証用のユーザープールを確認できません。",
    )
    # Image digests do not affect the set of resources, only the phase does.
    expected = resources(load("template.yaml"), Phase="private", **SAMPLES)
    rows = aws(
        "cloudformation",
        "list-stack-resources",
        "--stack-name",
        STACK,
        query="StackResourceSummaries[?ResourceStatus!='DELETE_COMPLETE']."
        "[LogicalResourceId,ResourceType,ResourceStatus]",
    )
    require(
        isinstance(rows, list)
        and len(rows) == len(expected)
        and {name: kind for name, kind, _ in rows}
        == {name: res["Type"] for name, res in expected.items()}
        and all(
            status in {"CREATE_COMPLETE", "UPDATE_COMPLETE"} for _, _, status in rows
        ),
        "非公開時の構成と一致しません。スタックのリソースと状態を確認してください。",
    )
    print(f"private / 構成一致 {len(rows)}件 / スタック内の公開用リソース 0件")
    flags = aws(
        "cognito-idp", "list-users", "--user-pool-id", pool, query="Users[*].[Enabled]"
    )
    require(
        isinstance(flags, list)
        and all(
            isinstance(f, list) and len(f) == 1 and type(f[0]) is bool for f in flags
        ),
        "検証ユーザーの状態を確認できません。",
    )
    print(f"Cognito / ユーザー {len(flags)}人 / 有効 {sum(f[0] for f in flags)}人")
    names = (POLICY_NAME, "SalesManagerApiUpdate")
    present = aws(
        "iam",
        "list-role-policies",
        "--role-name",
        ROLE,
        query="[" + ",".join(f"contains(PolicyNames,'{name}')" for name in names) + "]",
    )
    require(
        isinstance(present, list)
        and len(present) == len(names)
        and all(type(p) is bool for p in present),
        "専用ロールのポリシーを確認できません。",
    )
    for name, installed in zip(names, present, strict=True):
        print(name, "登録あり" if installed else "登録なし")


def private_stack(account):
    require(re.fullmatch(r"[0-9]{12}", account), "対象アカウントを確認してください。")
    stack = aws(
        "cloudformation",
        "describe-stacks",
        "--stack-name",
        STACK,
        query="Stacks[0].{ID:StackId,Status:StackStatus,Role:RoleARN,Params:Parameters,"
        "Keys:Outputs[].OutputKey}",
    )
    current = {p["ParameterKey"]: p["ParameterValue"] for p in stack["Params"]}
    require(
        stack["Status"] in {"UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}
        and current["Phase"] == "private"
        and stack["Keys"]
        and "WebOrigin" not in stack["Keys"]
        and stack["Role"] == f"arn:aws:iam::{account}:role/{ROLE}"
        and stack["ID"].startswith(
            f"arn:aws:cloudformation:{REGION}:{account}:stack/{STACK}/"
        ),
        "非公開スタックの状態・サービスロールが想定外です。",
    )
    return stack, current


def api_change_summary(rows):
    """Show only known logical IDs and metadata, never AWS IDs or property values."""
    fields = (
        {"Modify", "Add", "Remove", "Import", "Dynamic"},
        {"ApiFunction", "WebRole", "WebFunction"},
        {"AWS::Lambda::Function", "AWS::IAM::Role"},
        {"True", "False", "Conditional"},
    )
    details = (
        {"Properties", "Metadata", "Tags"},
        {"Code", "Environment", "Policies", "Role"},
        {"Always", "Conditionally", "Never"},
        {
            "DirectModification",
            "ParameterReference",
            "ResourceAttribute",
            "ResourceReference",
        },
        {"Dynamic", "Static"},
        {
            "ApiDigest",
            "WebDigest",
            "Phase",
            "ApiFunction",
            "WebRole",
            "ApiFunction.Arn",
            "WebRole.Arn",
        },
    )

    def safe(values, allowed):
        return " ".join(
            "-" if value is None else value if value in choices else "other"
            for value, choices in zip(values, allowed, strict=True)
        )

    lines = [f"CloudFormationの変更予定 {len(rows)}件（未実行）"]
    for row in rows:
        scope = [s if s in details[0] else "other" for s in row[4] or []]
        lines.append(safe(row[:4], fields) + " " + (",".join(scope) or "-"))
        for detail in row[5] or []:
            lines.append("  " + safe(detail, details))
    return "\n".join(lines)


def matches_api_changes(rows):
    """Allow the API code update and only its observed GetAtt reevaluations."""
    expected = {
        "ApiFunction": (
            "AWS::Lambda::Function",
            {
                ("Code", "ParameterReference", "Static", "ApiDigest"),
                ("Code", "DirectModification", "Dynamic", None),
            },
        ),
        "WebFunction": (
            "AWS::Lambda::Function",
            {
                ("Environment", "ResourceAttribute", "Dynamic", "ApiFunction.Arn"),
                ("Role", "ResourceAttribute", "Dynamic", "WebRole.Arn"),
            },
        ),
        "WebRole": (
            "AWS::IAM::Role",
            {
                ("Policies", "ResourceAttribute", "Dynamic", "ApiFunction.Arn"),
            },
        ),
    }
    seen = set()
    for action, name, kind, replacement, scope, details in rows:
        if name not in expected or name in seen:
            return False
        seen.add(name)
        resource_type, allowed = expected[name]
        if (
            action != "Modify"
            or kind != resource_type
            or replacement != "False"
            or scope != ["Properties"]
            or not details
            or len(details) != len(allowed)
        ):
            return False
        actual = set()
        for attribute, field, recreation, source, evaluation, cause in details:
            if attribute != "Properties" or recreation != "Never":
                return False
            actual.add((field, source, evaluation, cause))
        if actual != allowed:
            return False
    return seen == {"ApiFunction"} or seen == set(expected)


def original_template(*target):
    body = aws(
        "cloudformation",
        "get-template",
        *target,
        "--template-stage",
        "Original",
        query="TemplateBody",
    )
    return yaml.safe_load(body) if isinstance(body, str) else body


def check_plan(account, change_id, *, api_digest=None):
    updating_api = api_digest is not None
    prefix = "api-fix" if updating_api else "public"
    require(
        re.fullmatch(r"[0-9]{12}", account)
        and re.fullmatch(
            rf"arn:aws:cloudformation:{REGION}:{account}:changeSet/{prefix}-[0-9]{{14}}/[a-zA-Z0-9-]+",
            change_id,
        ),
        "対象の変更セットIDを確認してください。",
    )
    stack, current = private_stack(account)
    if updating_api:
        require(
            stack["Status"] == "UPDATE_COMPLETE" and api_digest != current["ApiDigest"],
            "非公開の更新完了と修正版のダイジェストを確認してください。",
        )
        expected_params = {**current, "ApiDigest": api_digest}
    else:
        expected_params = {**current, "Phase": "public"}
    target = ("--stack-name", STACK, "--change-set-name", change_id)
    plan = aws(
        "cloudformation",
        "describe-change-set",
        *target,
        query="{ID:StackId,Plan:ChangeSetId,Status:Status,Execution:ExecutionStatus,"
        "Params:Parameters,Changes:Changes[].[ResourceChange.Action,"
        "ResourceChange.LogicalResourceId,ResourceChange.ResourceType,"
        "ResourceChange.Replacement,ResourceChange.Scope,"
        "ResourceChange.Details[].[Target.Attribute,Target.Name,Target.RequiresRecreation,"
        "ChangeSource,Evaluation,CausingEntity]]}",
    )
    require(
        plan["ID"] == stack["ID"]
        and plan["Plan"] == change_id
        and (plan["Status"], plan["Execution"]) == ("CREATE_COMPLETE", "AVAILABLE"),
        "指定したスタックの実行待ち変更セットを確認できません。",
    )
    params = {}
    for param in plan["Params"]:
        key = param["ParameterKey"]
        if param.get("UsePreviousValue"):
            require(
                param.get("ParameterValue", current[key]) == current[key],
                "以前の値と指定値が矛盾しています。",
            )
            params[key] = current[key]
        else:
            params[key] = param["ParameterValue"]
    require(
        len(plan["Params"]) == 3
        and params == expected_params
        and all(
            re.fullmatch(r"sha256:[a-f0-9]{64}", params[k])
            for k in ("ApiDigest", "WebDigest")
        ),
        "Phaseまたはイメージのダイジェストが想定外です。",
    )
    template = load("template.yaml")
    require(
        original_template(*target) == template,
        "変更セットと手元のテンプレートが一致しません。",
    )
    proposed = resources(template, **params)
    diff = changes(resources(template, **current), proposed)
    rows = plan["Changes"]
    if updating_api:
        require(
            original_template("--stack-name", STACK) == template,
            "配備中のテンプレートと修正版のテンプレートが一致しません。",
        )
        require(
            not diff["add"]
            and not diff["remove"]
            and diff["modify"] == ["ApiFunction"],
            "手元のテンプレートでApiFunction以外にも差分があります。",
        )
        if not matches_api_changes(rows):
            raise SystemExit(
                "APIのコード変更と想定したARN参照の再評価に一致しません。\n"
                + api_change_summary(rows)
            )
        return
    summaries = [row[:4] for row in rows]
    expected = [["Add", key, proposed[key]["Type"], None] for key in diff["add"]]
    expected.append(["Modify", "WebFunction", "AWS::Lambda::Function", "False"])
    require(
        len(diff["add"]) == 5
        and not diff["remove"]
        and diff["modify"] == ["WebFunction"]
        and sorted(summaries) == sorted(expected),
        "公開用の追加5件・WebFunctionの変更1件（置換なし）と一致しません。",
    )


def check_role(names):
    require(
        aws("apigatewayv2", "get-apis", query="length(Items)") == 0,
        "東京に既存のHTTPまたはWebSocket APIがあります。権限を再検討してください。",
    )
    role = ("--role-name", ROLE)
    require(
        aws("iam", "get-role", *role, query="Role.AssumeRolePolicyDocument")
        == load("cloudformation-trust.yaml"),
        "信頼ポリシーが一致しません。",
    )
    require(
        aws(
            "iam",
            "list-attached-role-policies",
            *role,
            query="length(AttachedPolicies)",
        )
        == 0
        and sorted(aws("iam", "list-role-policies", *role, query="PolicyNames"))
        == sorted(names),
        "専用ロールのポリシー構成が想定外です。上書きせず確認してください。",
    )


def installed_policy(name):
    installed = aws(
        "iam",
        "get-role-policy",
        "--role-name",
        ROLE,
        "--policy-name",
        name,
        query="PolicyDocument",
    )
    return json.loads(unquote(installed)) if isinstance(installed, str) else installed


def api_update(account, change_id, digest, mode):
    """Only one API image change. Never reuse a public plan or overwrite a policy."""
    name = "SalesManagerApiUpdate"
    require(
        re.fullmatch(r"sha256:[a-f0-9]{64}", digest),
        "修正版のダイジェストを確認してください。",
    )
    if mode == "cleanup-api":
        stack, params = private_stack(account)
        require(
            stack["Status"] == "UPDATE_COMPLETE" and params["ApiDigest"] == digest,
            "修正版への更新完了を確認できません。",
        )
    else:
        require(mode in {"prepare-api", "verify-api"}, "確認方法を指定してください。")
        check_plan(account, change_id, api_digest=digest)
    policy = json.dumps(
        load("cloudformation-api-update-policy.yaml"), separators=(",", ":")
    )
    policy = policy.replace("ACCOUNT_ID", account)
    if mode == "prepare-api":
        web_policy(account, registered=True)
        return policy
    check_role(["SalesManagerFoundation", "SalesManagerPrivate", POLICY_NAME, name])
    require(
        installed_policy(name) == json.loads(policy),
        "API更新用ポリシーが一致しません。",
    )
    return "verified"


def web_policy(account, *, registered, repair=False):
    names = ["SalesManagerFoundation", "SalesManagerPrivate"]
    if registered:
        names.append(POLICY_NAME)
    check_role(names)
    policy = json.dumps(load("cloudformation-web-policy.yaml"), separators=(",", ":"))
    policy = policy.replace("ACCOUNT_ID", account)
    if registered:
        installed = installed_policy(POLICY_NAME)
        if repair:
            # Compare the entire document, including conditions and statement order.
            # Never turn a different deployed policy into the local copy.
            addition = {
                "Sid": "TagWebStageOnCreate",
                "Effect": "Allow",
                "Action": "apigateway:TagResource",
                "Resource": f"arn:aws:apigateway:{REGION}::/apis/*/stages",
                "Condition": {"StringEquals": {"aws:RequestedRegion": REGION}},
            }
            require(
                isinstance(installed, dict)
                and isinstance(installed.get("Statement"), list)
                and {**installed, "Statement": [*installed["Statement"], addition]}
                == json.loads(policy),
                "既存の公開用ポリシーとの差分がタグ付け1件ではありません。"
                "適用済みか、想定外の変更がないか確認してください。",
            )
            return policy
        require(
            installed == json.loads(policy), "登録済みの公開用ポリシーが一致しません。"
        )
        return "verified"
    return policy


def prepare(account, change_id, registered=False):
    check_plan(account, change_id)
    return web_policy(account, registered=registered)


def stage_policy(account, *, repair):
    """Inspect a rollback before creating a replacement change set."""
    stack, _ = private_stack(account)
    require(
        stack["Status"] == "UPDATE_ROLLBACK_COMPLETE",
        "公開の更新失敗後に非公開へ戻った状態か確認してください。",
    )
    return web_policy(account, registered=True, repair=repair)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["after-stop"]:
            after_stop()
            sys.exit(0)
        if sys.argv[1:] == ["diagnose"]:
            diagnose()
            sys.exit(0)
        if sys.argv[2:] in (["repair-stage"], ["verify-stage"]):
            print(stage_policy(sys.argv[1], repair=sys.argv[2] == "repair-stage"))
            sys.exit(0)
        if len(sys.argv) == 5:
            print(api_update(*sys.argv[1:]))
            sys.exit(0)
        account, change_id, mode = sys.argv[1:]
        require(mode in {"prepare", "registered"}, "確認方法を指定してください。")
        print(prepare(account, change_id, registered=mode == "registered"))
    except CHECK_ERRORS:
        raise SystemExit(
            "AWSの応答、変更セットID、手元のYAMLを確認してください。"
        ) from None
