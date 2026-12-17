"""Check our CloudFormation boundaries against the app without AWS credentials."""

import json
from unittest.mock import Mock

import pytest
import verify_day22_infra as plan
import verify_local_aws
import yaml
from sales_manager_api.bootstrap import ATTRIBUTES, KEY_SCHEMA
from sales_manager_api.repository import DynamoRepository


@pytest.fixture
def template():
    return yaml.safe_load(plan.TEMPLATE.read_text(encoding="utf-8"))


@pytest.fixture
def public(template):
    return plan.resources(template, Phase="public", **plan.SAMPLES)


def props(stack, name):
    return stack[name]["Properties"]


def test_default_has_no_runtime_or_public_route(template):
    assert set(plan.resources(template)) == {
        "Sales",
        "Sessions",
        "Exports",
        "ExportsPolicy",
        "Users",
        "LoginClient",
        "AdminGroup",
        "CursorKey",
        "ApiImages",
        "WebImages",
    }
    assert template["Outputs"]["WebOrigin"]["Condition"] == "PublishWeb"


def test_explicit_publication_only_changes_web_and_ingress(template):
    diff = plan.preview(template)
    assert diff["foundation_to_private"]["total"] == 16
    assert diff["foundation_to_private"]["remove"] == []
    assert diff["foundation_to_private"]["modify"] == []
    ingress = ["AllowWebInvoke", "FrontDoor", "WebIntegration", "WebRoute", "WebStage"]
    assert diff["private_to_public"] == {
        "add": ingress,
        "remove": [],
        "modify": ["WebFunction"],
        "total": 21,
    }
    assert diff["public_to_private"] == {
        "add": [],
        "remove": ingress,
        "modify": ["WebFunction"],
        "total": 16,
    }
    private = plan.resources(template, Phase="private", **plan.SAMPLES)
    assert props(private, "WebFunction")["Environment"]["Variables"][
        "PUBLIC_ORIGIN"
    ] == ("https://disabled.invalid")


@pytest.mark.parametrize("phase", ["private", "public"])
@pytest.mark.parametrize("key", ["ApiDigest", "WebDigest"])
@pytest.mark.parametrize("bad", ["", "latest", "sha256:" + "z" * 64])
def test_both_immutable_images_required(template, phase, key, bad):
    with pytest.raises(ValueError):
        plan.resources(template, Phase=phase, **{**plan.SAMPLES, key: bad})


def test_unknown_phase_and_unhandled_predicates_fail_closed(template):
    with pytest.raises(ValueError):
        plan.resources(template, Phase="prod")
    template["Conditions"]["PublishWeb"] = {"Fn::Unknown": []}
    with pytest.raises(ValueError):
        plan.preview(template)


def test_store_key_and_retention_match_app(public):
    sales = props(public, "Sales")
    assert sales["AttributeDefinitions"] == ATTRIBUTES
    assert sales["KeySchema"] == KEY_SCHEMA
    assert sales["PointInTimeRecoverySpecification"]["PointInTimeRecoveryEnabled"]
    for name in ("Sales", "Sessions"):
        assert props(public, name)["BillingMode"] == "PAY_PER_REQUEST"
    for name in ("Sales", "Exports", "Users"):
        assert public[name]["DeletionPolicy"] == "RetainExceptOnCreate"
        assert public[name]["UpdateReplacePolicy"] == "Retain"
    assert props(public, "Sessions")["TimeToLiveSpecification"] == {
        "Enabled": True,
        "AttributeName": "expires_at",
    }
    assert props(public, "Sessions")["KeySchema"] == [
        {"AttributeName": "session_hash", "KeyType": "HASH"}
    ]


def test_private_csv_and_https_only(public):
    bucket = props(public, "Exports")
    assert bucket["PublicAccessBlockConfiguration"] == dict.fromkeys(
        [
            "BlockPublicAcls",
            "BlockPublicPolicy",
            "IgnorePublicAcls",
            "RestrictPublicBuckets",
        ],
        True,
    )
    assert "AES256" in json.dumps(bucket["BucketEncryption"])
    (deny,) = props(public, "ExportsPolicy")["PolicyDocument"]["Statement"]
    assert deny["Effect"] == "Deny"
    assert deny["Condition"]["Bool"]["aws:SecureTransport"] == "false"


def test_login_matches_store_and_token_lifetime(public, template):
    assert props(public, "Users")["AdminCreateUserConfig"]["AllowAdminCreateUserOnly"]
    client = props(public, "LoginClient")
    assert client["GenerateSecret"] is False
    assert client["ExplicitAuthFlows"] == ["ALLOW_USER_PASSWORD_AUTH"]
    assert client["AccessTokenValidity"] == 15
    assert client["TokenValidityUnits"]["AccessToken"] == "minutes"
    variables = props(public, "ApiFunction")["Environment"]["Variables"]
    assert (
        props(public, "AdminGroup")["GroupName"]
        == f"sales-{variables['STORE_ID']}-admins"
    )
    assert variables["COGNITO_CLIENT_ID"] == {"Ref": "LoginClient"}
    assert variables["COGNITO_POOL_ID"] == {"Ref": "Users"}
    assert variables["CURSOR_SECRET_ARN"] == {"Ref": "CursorKey"}
    assert props(public, "CursorKey")["GenerateSecretString"]["PasswordLength"] >= 32
    assert "CursorKey" not in json.dumps(template["Outputs"])
    assert "CursorKey" not in json.dumps(props(public, "WebFunction"))


@pytest.mark.parametrize("name", ["Api", "Web"])
def test_images_roles_and_no_local_credentials(public, name):
    image = props(public, name + "Images")
    assert image["ImageTagMutability"] == "IMMUTABLE"
    assert image["EmptyOnDelete"] is False
    function = props(public, name + "Function")
    assert function["PackageType"] == "Image"
    assert function["Code"]["ImageUri"]["Fn::Sub"] == (
        "${" + name + "Images.RepositoryUri}@" + plan.SAMPLES[name + "Digest"]
    )
    assert function["Role"] == {"Fn::GetAtt": [name + "Role", "Arn"]}
    env = function["Environment"]["Variables"]
    assert env["APP_ENV"] == "aws"
    assert (
        not {
            "AWS_REGION",
            "AWS_ENDPOINT_URL",
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
            "API_BASE_URL",
        }
        & env.keys()
    )
    assert "localhost" not in str(env) and "127.0.0.1" not in str(env)


def grants(stack, name):
    role = props(stack, name + "Role")
    assert "ManagedPolicyArns" not in role
    (trust,) = role["AssumeRolePolicyDocument"]["Statement"]
    assert trust["Principal"] == {"Service": "lambda.amazonaws.com"}
    (policy,) = role["Policies"]
    rules = policy["PolicyDocument"]["Statement"]
    assert all(s["Effect"] == "Allow" for s in rules)
    result = {s["Sid"]: s for s in rules}
    assert len(result) == len(rules)
    return result


def test_permissions_do_not_cross_stores_or_roles(public):
    web, api = grants(public, "Web"), grants(public, "Api")
    assert set(web) == {"SessionAccess", "InvokeApi", "WebLogging"}
    assert set(api) == {
        "ReadStore",
        "WriteStore",
        "ExportCsv",
        "CursorSigning",
        "ApiLogging",
    }
    for statement in (*web.values(), *api.values()):
        assert isinstance(statement["Resource"], dict)
        assert all("*" not in action for action in statement["Action"])
    assert web["InvokeApi"]["Resource"] == {"Fn::GetAtt": ["ApiFunction", "Arn"]}
    assert web["InvokeApi"]["Action"] == ["lambda:InvokeFunction"]
    assert web["SessionAccess"]["Resource"] == {"Fn::GetAtt": ["Sessions", "Arn"]}
    assert set(web["SessionAccess"]["Action"]) == {
        "dynamodb:GetItem",
        "dynamodb:PutItem",
        "dynamodb:DeleteItem",
    }
    store = props(public, "ApiFunction")["Environment"]["Variables"]["STORE_ID"]
    prefix = DynamoRepository(None, "unused", store).prefix
    for key in ("ReadStore", "WriteStore"):
        assert api[key]["Resource"] == {"Fn::GetAtt": ["Sales", "Arn"]}
        condition = api[key]["Condition"]
        assert condition["ForAllValues:StringLike"]["dynamodb:LeadingKeys"] == [
            prefix + "*"
        ]
        assert condition["Null"]["dynamodb:LeadingKeys"] == "false"
    assert set(api["ReadStore"]["Action"]) == {"dynamodb:GetItem", "dynamodb:Query"}
    assert set(api["WriteStore"]["Action"]) == {
        "dynamodb:PutItem",
        "dynamodb:DeleteItem",
        "dynamodb:ConditionCheckItem",
    }
    assert api["WriteStore"]["Condition"]["StringEquals"] == {
        "dynamodb:EnclosingOperation": "TransactWriteItems"
    }
    assert api["ExportCsv"]["Resource"] == {
        "Fn::Sub": "${Exports.Arn}/exports/" + store + "/*"
    }
    assert api["CursorSigning"]["Resource"] == {"Ref": "CursorKey"}
    assert api["CursorSigning"]["Action"] == ["secretsmanager:GetSecretValue"]


def test_only_web_has_gateway_invocation(public):
    assert not any(v["Type"] == "AWS::Lambda::Url" for v in public.values())
    assert props(public, "WebIntegration")["IntegrationUri"] == {
        "Fn::GetAtt": ["WebFunction", "Arn"]
    }
    assert props(public, "WebFunction")["Environment"]["Variables"][
        "PUBLIC_ORIGIN"
    ] == {"Fn::GetAtt": ["FrontDoor", "ApiEndpoint"]}
    perm = props(public, "AllowWebInvoke")
    assert perm["FunctionName"] == {"Ref": "WebFunction"}
    assert perm["Principal"] == "apigateway.amazonaws.com"
    assert perm["SourceAccount"] == {"Ref": "AWS::AccountId"}
    assert "${FrontDoor}/" in perm["SourceArn"]["Fn::Sub"]
    assert (
        props(public, "ApiFunction")["Timeout"]
        < props(public, "WebFunction")["Timeout"]
        < props(public, "WebIntegration")["TimeoutInMillis"] / 1000
        <= 30
    )


def test_emulator_uses_only_loopback_validate_template(monkeypatch, template):
    fake = Mock()
    fake.validate_template.return_value = {
        "Parameters": [
            {"ParameterKey": k, "DefaultValue": v["Default"]}
            for k, v in template["Parameters"].items()
        ],
        "Capabilities": ["CAPABILITY_IAM"],
    }
    client = Mock(return_value=fake)
    monkeypatch.setattr(verify_local_aws, "local_session", lambda: None)
    monkeypatch.setattr(verify_local_aws, "local_client", client)
    plan.validate_local("fixture", template)
    client.assert_called_once_with(None, "cloudformation", "http://127.0.0.1:4566")
    fake.validate_template.assert_called_once_with(TemplateBody="fixture")
    fake.close.assert_called_once()
    fake.validate_template.return_value["Capabilities"] = []
    with pytest.raises(ValueError, match="IAM"):
        plan.validate_local("fixture", template)
