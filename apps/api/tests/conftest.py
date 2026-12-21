from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch, request):
    for name in (
        "APP_ENV",
        "LOG_LEVEL",
        "AWS_REGION",
        "AWS_ENDPOINT_URL",
        "DYNAMODB_TABLE",
        "STORE_ID",
        "S3_EXPORT_BUCKET",
        "COGNITO_POOL_ID",
        "COGNITO_CLIENT_ID",
    ):
        monkeypatch.delenv(name, raising=False)
    # Authentication and Lambda tests exercise the real gate.
    # No runtime environment flag can disable authentication.
    if request.node.path.name not in {"test_auth.py", "test_lambda_handler.py"}:
        from sales_manager_api.auth import CognitoAuth, Principal

        monkeypatch.setattr(
            CognitoAuth,
            "principal",
            lambda self, headers: Principal(
                "local-admin", self.settings.store_id, 2**31
            ),
        )


@pytest.fixture
def contract_validator():
    root = Path(__file__).resolve().parents[3]
    contract = yaml.safe_load((root / "docs/contracts/openapi.yaml").read_text())

    def validate(name, body):
        Draft202012Validator(
            {
                "components": contract["components"],
                "$ref": f"#/components/schemas/{name}",
            },
            format_checker=FormatChecker(),
        ).validate(body)

    return validate
