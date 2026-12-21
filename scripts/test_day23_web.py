"""Check the publish plan and temporary service policy with offline CLI responses."""

import json
from urllib.parse import quote

import day23_web as web
import jmespath
import pytest
from verify_day22_infra import SAMPLES

ACCOUNT = "1" * 12
PREFIX = f"arn:aws:cloudformation:ap-northeast-1:{ACCOUNT}"
PLAN = f"{PREFIX}:changeSet/public-20261220121500/example"
FIX = PLAN.replace("public-", "api-fix-")
DIGEST = "sha256:" + "c" * 64
STACK_ID = f"{PREFIX}:stack/sales-manager-dev/example"
NAMES = ["SalesManagerFoundation", "SalesManagerPrivate"]


@pytest.fixture
def responses(monkeypatch):
    rows = []
    template = web.load("template.yaml")
    for key in (
        "FrontDoor",
        "AllowWebInvoke",
        "WebRoute",
        "WebStage",
        "WebIntegration",
        "WebFunction",
    ):
        row = {
            "ResourceType": template["Resources"][key]["Type"],
            "LogicalResourceId": key,
            "Action": "Add",
        }
        if key == "WebFunction":
            row.update(Action="Modify", Replacement="False")
        rows.append({"ResourceChange": row})
    plan = {
        "StackId": STACK_ID,
        "ChangeSetId": PLAN,
        "Status": "CREATE_COMPLETE",
        "ExecutionStatus": "AVAILABLE",
        "Changes": rows,
        "Parameters": [
            {"ParameterKey": "Phase", "ParameterValue": "public"},
            {"ParameterKey": "WebDigest", "UsePreviousValue": True},
            {"ParameterKey": "ApiDigest", "ParameterValue": SAMPLES["ApiDigest"]},
        ],
    }
    stack = {
        "StackId": STACK_ID,
        "StackStatus": "UPDATE_COMPLETE",
        "Outputs": [{"OutputKey": "WebRepository"}],
        "RoleARN": f"arn:aws:iam::{ACCOUNT}:role/sales-manager-cfn-dev",
        "Parameters": [
            {"ParameterKey": k, "ParameterValue": v}
            for k, v in dict(Phase="private", **SAMPLES).items()
        ],
    }
    data = {
        "describe-change-set": plan,
        "describe-stacks": {"Stacks": [stack]},
        "get-template": {"TemplateBody": web.TEMPLATE.read_text()},
        "deployed-template": {"TemplateBody": web.TEMPLATE.read_text()},
        "get-apis": {"Items": []},
        "get-role": {
            "Role": {"AssumeRolePolicyDocument": web.load("cloudformation-trust.yaml")}
        },
        "list-attached-role-policies": {"AttachedPolicies": []},
        "list-role-policies": {"PolicyNames": NAMES.copy()},
    }

    def read(service, operation, *args, query):
        if service == "cloudformation":
            assert args[:2] == ("--stack-name", web.STACK)
            if operation == "get-template" and args[2:] == (
                "--template-stage",
                "Original",
            ):
                return jmespath.search(query, data["deployed-template"])
            if operation not in {"describe-stacks", "describe-stack-events"}:
                assert args[2:4] in (
                    ("--change-set-name", PLAN),
                    ("--change-set-name", FIX),
                )
        elif service == "iam":
            assert args[:2] == ("--role-name", web.ROLE)
        else:
            assert (service, operation) == ("apigatewayv2", "get-apis")
        return jmespath.search(query, data[operation])

    monkeypatch.setattr(web, "aws", read)
    return data


def modification(name, kind, *details):
    return {
        "ResourceChange": {
            "Action": "Modify",
            "LogicalResourceId": name,
            "ResourceType": kind,
            "Replacement": "False",
            "Scope": ["Properties"],
            "Details": [
                {
                    "Target": {
                        "Attribute": "Properties",
                        "Name": field,
                        "RequiresRecreation": "Never",
                    },
                    "ChangeSource": source,
                    "Evaluation": evaluation,
                    **({"CausingEntity": cause} if cause else {}),
                }
                for field, source, evaluation, cause in details
            ],
        }
    }


@pytest.fixture
def update(responses):
    plan = responses["describe-change-set"]
    plan["ChangeSetId"] = FIX
    plan["Parameters"][0]["ParameterValue"] = "private"
    plan["Parameters"][2]["ParameterValue"] = DIGEST
    plan["Changes"] = [
        modification(
            "ApiFunction",
            "AWS::Lambda::Function",
            ("Code", "ParameterReference", "Static", "ApiDigest"),
            ("Code", "DirectModification", "Dynamic", None),
        )
    ]
    responses["list-role-policies"]["PolicyNames"].append(web.POLICY_NAME)
    responses["get-role-policy"] = {
        "PolicyDocument": json.loads(
            json.dumps(web.load("cloudformation-web-policy.yaml")).replace(
                "ACCOUNT_ID", ACCOUNT
            )
        )
    }
    return responses


@pytest.fixture
def linked(update):
    # Anonymized change details reported for the private API update.
    update["describe-change-set"]["Changes"].extend(
        [
            modification(
                "WebFunction",
                "AWS::Lambda::Function",
                ("Environment", "ResourceAttribute", "Dynamic", "ApiFunction.Arn"),
                ("Role", "ResourceAttribute", "Dynamic", "WebRole.Arn"),
            ),
            modification(
                "WebRole",
                "AWS::IAM::Role",
                ("Policies", "ResourceAttribute", "Dynamic", "ApiFunction.Arn"),
            ),
        ]
    )
    return update


def test_api_only_plan_without_references(update):
    assert web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")


def test_api_update_order_independent(linked):
    rows = linked["describe-change-set"]["Changes"]
    rows.reverse()
    for row in rows:
        row["ResourceChange"]["Details"].reverse()
    assert web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")


@pytest.mark.parametrize(
    ("index", "field", "value"),
    [
        (0, "Target.Name", "Environment"),
        (0, "CausingEntity", "WebDigest"),
        (0, "Evaluation", "Dynamic"),
        (1, "Target.RequiresRecreation", "Always"),
        (1, "Target.Attribute", "Metadata"),
        (1, "Target.Name", "Code"),
        (1, "CausingEntity", "WebRole.Arn"),
        (1, "Evaluation", "Static"),
        (2, "Target.Name", "AssumeRolePolicyDocument"),
        (2, "ChangeSource", "DirectModification"),
        (2, "CausingEntity", "SomeOtherFunction.Arn"),
        (2, "Evaluation", "Static"),
    ],
)
def test_reject_unexpected_change_detail(linked, index, field, value):
    detail = linked["describe-change-set"]["Changes"][index]["ResourceChange"][
        "Details"
    ][0]
    if field.startswith("Target."):
        detail = detail["Target"]
    detail[field.split(".")[-1]] = value
    with pytest.raises(SystemExit, match="変更予定"):
        web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")


@pytest.mark.parametrize(
    "case",
    [
        "replaced",
        "duplicate",
        "partial",
        "add",
        "scope",
        "type",
        "missing",
        "extra",
        "repeated",
        "deployed",
    ],
)
def test_reject_mismatched_dependencies(linked, case):
    rows = linked["describe-change-set"]["Changes"]
    role = rows[-1]["ResourceChange"]
    if case == "replaced":
        role["Replacement"] = "Conditional"
    elif case == "duplicate":
        rows[0] = rows[1]
    elif case == "partial":
        rows.pop()
    elif case == "add":
        role["Action"] = "Add"
    elif case == "scope":
        role["Scope"].append("Tags")
    elif case == "type":
        role["ResourceType"] = "AWS::IAM::Policy"
    elif case == "missing":
        role.pop("Details")
    elif case == "extra":
        role["Details"].append(role["Details"][0])
    elif case == "repeated":
        details = rows[1]["ResourceChange"]["Details"]
        details[1] = details[0]
    else:
        linked["deployed-template"]["TemplateBody"] = {}
    with pytest.raises(SystemExit):
        web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")


def test_private_api_update_and_temporary_policy_lifecycle(linked):
    update = linked
    policy = json.loads(web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api"))
    assert policy["Statement"] == [
        {
            "Sid": "UpdatePrivateApi",
            "Effect": "Allow",
            "Action": [
                "lambda:UpdateFunctionCode",
                "lambda:UpdateFunctionConfiguration",
            ],
            "Resource": (
                f"arn:aws:lambda:ap-northeast-1:{ACCOUNT}:function:{web.STACK}-api"
            ),
        }
    ]
    with pytest.raises(SystemExit):
        web.api_update(ACCOUNT, FIX, DIGEST, "verify-api")
    update["list-role-policies"]["PolicyNames"].append("SalesManagerApiUpdate")
    with pytest.raises(SystemExit):
        web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")
    with pytest.raises(SystemExit):
        web.api_update(ACCOUNT, FIX, DIGEST, "verify-api")
    update["get-role-policy"]["PolicyDocument"] = policy
    assert web.api_update(ACCOUNT, FIX, DIGEST, "verify-api") == "verified"
    with pytest.raises(SystemExit):
        web.api_update(ACCOUNT, "", DIGEST, "cleanup-api")
    update["describe-stacks"]["Stacks"][0]["Parameters"][1]["ParameterValue"] = DIGEST
    assert web.api_update(ACCOUNT, "", DIGEST, "cleanup-api") == "verified"
    with pytest.raises(SystemExit):
        web.api_update(ACCOUNT, FIX, DIGEST, "verify-api")


@pytest.mark.parametrize(
    "case",
    [
        "public",
        "phase",
        "digest",
        "web",
        "replace",
        "extra",
        "template",
        "status",
        "api",
    ],
)
def test_private_api_update_rejects_drift(update, case):
    plan = update["describe-change-set"]
    if case == "phase":
        plan["Parameters"][0]["ParameterValue"] = "public"
    elif case == "digest":
        plan["Parameters"][2]["ParameterValue"] = SAMPLES["ApiDigest"]
    elif case == "web":
        plan["Parameters"][1] = {"ParameterKey": "WebDigest", "ParameterValue": DIGEST}
    elif case == "replace":
        plan["Changes"][0]["ResourceChange"]["Replacement"] = "Conditional"
    elif case == "extra":
        plan["Changes"].append(plan["Changes"][0])
    elif case == "template":
        update["get-template"]["TemplateBody"] = {}
    elif case == "status":
        update["describe-stacks"]["Stacks"][0]["StackStatus"] = (
            "UPDATE_ROLLBACK_COMPLETE"
        )
    elif case == "api":
        update["get-apis"]["Items"].append({"ApiId": "other"})
    with pytest.raises(SystemExit):
        web.api_update(
            ACCOUNT, PLAN if case == "public" else FIX, DIGEST, "prepare-api"
        )


def test_api_plan_failure_explains_differences_without_raw_values(update):
    rows = update["describe-change-set"]["Changes"]
    rows.append(
        {
            "ResourceChange": {
                "Action": "Modify",
                "LogicalResourceId": "WebFunction",
                "PhysicalResourceId": "private-marker",
                "ResourceType": "AWS::Lambda::Function",
                "Replacement": "Conditional",
                "Scope": ["Properties"],
                "Details": [
                    {
                        "Target": {
                            "Attribute": "Properties",
                            "Name": "Environment",
                            "RequiresRecreation": "Conditionally",
                            "AfterValue": "private-marker",
                        },
                        "ChangeSource": "ResourceAttribute",
                        "Evaluation": "Dynamic",
                        "CausingEntity": "ApiFunction.Arn",
                    }
                ],
            }
        }
    )
    rows.append(
        {
            "ResourceChange": {
                "Action": "Remove",
                "LogicalResourceId": "private-marker",
                "ResourceType": "private-marker",
                "Details": [{"CausingEntity": "private-marker"}],
            }
        }
    )
    with pytest.raises(SystemExit) as error:
        web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")
    message = str(error.value)
    assert "変更予定 3件（未実行）" in message
    assert "Modify WebFunction AWS::Lambda::Function Conditional Properties" in message
    assert (
        "Environment Conditionally ResourceAttribute Dynamic ApiFunction.Arn" in message
    )
    assert "Remove other other" in message
    assert "private-marker" not in message and ACCOUNT not in message


def test_api_plan_does_not_drop_missing_resource_change(update):
    update["describe-change-set"]["Changes"].append({})
    with pytest.raises(SystemExit, match="変更予定 2件"):
        web.api_update(ACCOUNT, FIX, DIGEST, "prepare-api")


@pytest.fixture
def rolled_back(responses):
    responses["describe-stacks"]["Stacks"][0]["StackStatus"] = (
        "UPDATE_ROLLBACK_COMPLETE"
    )
    responses["list-role-policies"]["PolicyNames"].append(web.POLICY_NAME)
    original = json.loads(
        json.dumps(web.load("cloudformation-web-policy.yaml")).replace(
            "ACCOUNT_ID", ACCOUNT
        )
    )
    original["Statement"].pop()
    responses["get-role-policy"] = {"PolicyDocument": original}
    # No pending plan is required to inspect or verify the policy repair.
    del responses["describe-change-set"]
    return responses


def test_repair_changes_only_stage_collection_tagging(rolled_back):
    role = rolled_back["get-role-policy"]
    original = role["PolicyDocument"]
    role["PolicyDocument"] = quote(json.dumps(original))
    proposal = json.loads(web.stage_policy(ACCOUNT, repair=True))
    assert proposal["Statement"][:-1] == original["Statement"]
    assert proposal["Statement"][-1] == {
        "Sid": "TagWebStageOnCreate",
        "Effect": "Allow",
        "Action": "apigateway:TagResource",
        "Resource": "arn:aws:apigateway:ap-northeast-1::/apis/*/stages",
        "Condition": {"StringEquals": {"aws:RequestedRegion": "ap-northeast-1"}},
    }
    with pytest.raises(SystemExit, match="登録済み"):
        web.stage_policy(ACCOUNT, repair=False)
    role["PolicyDocument"] = proposal
    assert web.stage_policy(ACCOUNT, repair=False) == "verified"
    with pytest.raises(SystemExit, match="差分"):
        web.stage_policy(ACCOUNT, repair=True)


@pytest.mark.parametrize(
    "case", ["drift", "role", "api", "origin", "status", "other_policy", "broader"]
)
def test_repair_stops_on_mismatch(rolled_back, monkeypatch, case):
    stack = rolled_back["describe-stacks"]["Stacks"][0]
    if case == "drift":
        rolled_back["get-role-policy"]["PolicyDocument"]["Statement"][0]["Resource"] = (
            "*"
        )
    elif case == "role":
        stack["RoleARN"] = "other"
    elif case == "api":
        rolled_back["get-apis"]["Items"].append({"ApiId": "other"})
    elif case == "origin":
        stack["Outputs"].append({"OutputKey": "WebOrigin"})
    elif case == "status":
        stack["StackStatus"] = "UPDATE_COMPLETE"
    elif case == "other_policy":
        rolled_back["list-role-policies"]["PolicyNames"].append("other")
    else:
        load = web.load

        def modified(name):
            policy = load(name)
            if name == "cloudformation-web-policy.yaml":
                policy["Statement"][-1]["Action"] = "apigateway:*"
            return policy

        monkeypatch.setattr(web, "load", modified)
    with pytest.raises(SystemExit):
        web.stage_policy(ACCOUNT, repair=True)


def test_diagnose_latest_attempt_only(responses, capsys):
    stack = responses["describe-stacks"]["Stacks"][0]
    stack["StackStatus"] = "UPDATE_ROLLBACK_COMPLETE"

    def event(name, status, reason="", kind="AWS::ApiGatewayV2::Api"):
        return dict(
            LogicalResourceId=name,
            ResourceStatus=status,
            ResourceStatusReason=reason,
            ResourceType=kind,
        )

    responses["describe-stack-events"] = {
        "StackEvents": [
            event("WebStage", "CREATE_FAILED", "Resource creation cancelled"),
            event(
                "FrontDoor",
                "CREATE_FAILED",
                f"User: {ACCOUNT} cannot perform: apigateway:POST on "
                "/apis/hidden-id (HandlerErrorCode: AccessDenied)",
            ),
            event(web.STACK, "UPDATE_IN_PROGRESS", kind="AWS::CloudFormation::Stack"),
            event("CursorKey", "CREATE_FAILED", "prior failure"),
        ]
    }
    web.diagnose()
    assert capsys.readouterr().out.splitlines() == [
        "UPDATE_ROLLBACK_COMPLETE / private / WebOrigin 0件",
        "東京のAPI Gateway v2 0件",
        "FrontDoor CREATE_FAILED apigateway:POST (apis) AccessDenied",
        "WebStage CREATE_FAILED cancelled -",
    ]


def test_diagnose_missing_update_boundary(responses, capsys):
    stack = responses["describe-stacks"]["Stacks"][0]
    stack["Outputs"].append({"OutputKey": "WebOrigin", "OutputValue": "hidden"})
    responses["get-apis"]["Items"].append({"ApiId": "hidden"})
    responses["describe-stack-events"] = {"StackEvents": []}
    with pytest.raises(SystemExit, match="開始"):
        web.diagnose()
    assert capsys.readouterr().out.splitlines() == [
        "UPDATE_COMPLETE / private / WebOrigin 1件",
        "東京のAPI Gateway v2 1件",
    ]


def test_prepare_and_confirm(responses):
    rendered = web.prepare(ACCOUNT, PLAN)
    assert "ACCOUNT_ID" not in rendered
    statements = json.loads(rendered)["Statement"]
    assert all(s["Resource"] != "*" for s in statements)
    by_sid = {s["Sid"]: s for s in statements}
    for sid, kind in (
        ("CreateNamedHttpApi", "Request"),
        ("DeleteNamedHttpApi", "Resource"),
    ):
        assert by_sid[sid]["Condition"]["StringEquals"] == {
            f"apigateway:{kind}/ApiName": web.STACK
        }
    for sid in ("UpdateWebFunction", "AllowOnlyApiGatewayPrincipal"):
        assert by_sid[sid]["Resource"] == (
            f"arn:aws:lambda:ap-northeast-1:{ACCOUNT}:function:sales-manager-dev-web"
        )
    assert by_sid["AllowOnlyApiGatewayPrincipal"]["Condition"]["StringEquals"] == {
        "lambda:Principal": "apigateway.amazonaws.com"
    }
    responses["list-role-policies"]["PolicyNames"].insert(0, web.POLICY_NAME)
    responses["get-role-policy"] = {"PolicyDocument": quote(rendered)}
    assert web.prepare(ACCOUNT, PLAN, registered=True) == "verified"
    responses["get-role-policy"]["PolicyDocument"] = {}
    with pytest.raises(SystemExit, match="登録済み"):
        web.prepare(ACCOUNT, PLAN, registered=True)


def test_new_plan_after_rollback(responses):
    stack = responses["describe-stacks"]["Stacks"][0]
    stack["StackStatus"] = "UPDATE_ROLLBACK_COMPLETE"
    responses["list-role-policies"]["PolicyNames"].append(web.POLICY_NAME)
    responses["get-role-policy"] = {
        "PolicyDocument": json.loads(
            json.dumps(web.load("cloudformation-web-policy.yaml")).replace(
                "ACCOUNT_ID", ACCOUNT
            )
        )
    }
    assert web.prepare(ACCOUNT, PLAN, registered=True) == "verified"
    responses["describe-change-set"]["ExecutionStatus"] = "EXECUTE_COMPLETE"
    with pytest.raises(SystemExit, match="実行待ち"):
        web.prepare(ACCOUNT, PLAN, registered=True)


@pytest.mark.parametrize(
    "case",
    [
        "id",
        "stack",
        "phase",
        "status",
        "origin",
        "rollback_failed",
        "rollback_api",
        "digest",
        "extra",
        "replace",
        "prior",
        "template",
        "api",
        "trust",
        "managed",
        "inline",
    ],
)
def test_stop_on_discrepancy(responses, case):
    plan = responses["describe-change-set"]
    if case == "id":
        plan["ChangeSetId"] += "other"
    elif case == "stack":
        plan["StackId"] += "other"
    elif case == "phase":
        plan["Parameters"][0]["ParameterValue"] = "private"
    elif case == "status":
        plan["ExecutionStatus"] = "OBSOLETE"
    elif case in {"origin", "rollback_failed", "rollback_api"}:
        stack = responses["describe-stacks"]["Stacks"][0]
        stack["StackStatus"] = "UPDATE_ROLLBACK_COMPLETE"
        if case == "origin":
            stack["Outputs"].append({"OutputKey": "WebOrigin"})
        elif case == "rollback_failed":
            stack["StackStatus"] = "UPDATE_ROLLBACK_FAILED"
        else:
            responses["get-apis"]["Items"].append({"ApiId": "leftover"})
    elif case == "digest":
        plan["Parameters"][2]["ParameterValue"] = SAMPLES["WebDigest"]
    elif case == "extra":
        plan["Changes"].append(plan["Changes"][0])
    elif case == "replace":
        plan["Changes"][-1]["ResourceChange"]["Replacement"] = "Conditional"
    elif case == "prior":
        responses["describe-stacks"]["Stacks"][0]["Parameters"][0]["ParameterValue"] = (
            "foundation"
        )
    elif case == "template":
        responses["get-template"]["TemplateBody"] = {}
    elif case == "api":
        responses["get-apis"]["Items"].append({"ApiId": "other"})
    elif case == "trust":
        responses["get-role"]["Role"]["AssumeRolePolicyDocument"] = {}
    elif case == "managed":
        responses["list-attached-role-policies"]["AttachedPolicies"].append({})
    else:
        responses["list-role-policies"]["PolicyNames"].append(web.POLICY_NAME)
    with pytest.raises(SystemExit):
        web.prepare(ACCOUNT, PLAN)


@pytest.fixture
def stopped(monkeypatch):
    pool = f"{web.REGION}_TestPool"
    manifest = web.resources(web.load("template.yaml"), Phase="private", **SAMPLES)
    rows = [
        {
            "LogicalResourceId": key,
            "ResourceType": item["Type"],
            "ResourceStatus": "CREATE_COMPLETE",
        }
        for key, item in manifest.items()
    ]
    rows.append(
        {
            "LogicalResourceId": "FrontDoor",
            "ResourceType": "AWS::ApiGatewayV2::Api",
            "ResourceStatus": "DELETE_COMPLETE",
        }
    )
    state = {
        "stack": {"UserPoolId": pool},
        "resources": {"StackResourceSummaries": rows},
        "users": {"Users": [{"Enabled": True, "Username": "hidden"}]},
        "role": {"PolicyNames": ["hidden", web.POLICY_NAME]},
    }
    allowed = {
        (
            "cloudformation",
            "list-stack-resources",
            "--stack-name",
            web.STACK,
        ): "resources",
        ("cognito-idp", "list-users", "--user-pool-id", pool): "users",
        ("iam", "list-role-policies", "--role-name", web.ROLE): "role",
    }

    def read(*args, query):
        return jmespath.search(query, state[allowed[args]])

    monkeypatch.setattr(web, "check_deployment", lambda: state["stack"])
    monkeypatch.setattr(web, "aws", read)
    return state


@pytest.mark.parametrize("enabled", [True, False])
def test_after_stop_reports_counts_only(stopped, capsys, enabled):
    stopped["users"]["Users"][0]["Enabled"] = enabled
    if not enabled:
        stopped["role"]["PolicyNames"] = ["SalesManagerApiUpdate"]
    web.after_stop()
    result = capsys.readouterr().out
    assert "構成一致 16件" in result and "公開用リソース 0件" in result
    assert f"ユーザー 1人 / 有効 {int(enabled)}人" in result
    assert ("SalesManagerWeb 登録あり" in result) == enabled
    assert ("SalesManagerApiUpdate 登録なし" in result) == enabled
    assert "TestPool" not in result and "hidden" not in result


@pytest.mark.parametrize(
    "issue", ["public", "missing", "failed", "wrong_type", "pool", "user"]
)
def test_after_stop_rejects_unexpected_state(stopped, capsys, issue):
    rows = stopped["resources"]["StackResourceSummaries"]
    if issue == "public":
        rows[-1]["ResourceStatus"] = "CREATE_COMPLETE"
    elif issue == "missing":
        rows.pop(0)
    elif issue == "failed":
        rows[0]["ResourceStatus"] = "DELETE_FAILED"
    elif issue == "wrong_type":
        rows[0]["ResourceType"] = "other"
    elif issue == "pool":
        stopped["stack"]["UserPoolId"] = "other_TestPool"
    else:
        stopped["users"]["Users"][0].pop("Enabled")
    with pytest.raises(SystemExit):
        web.after_stop()
    assert "hidden" not in capsys.readouterr().out
