"""Preview the three CloudFormation phases without reading an AWS account."""

import argparse
import json
import re
from contextlib import closing
from pathlib import Path

import yaml

TEMPLATE = Path(__file__).resolve().parents[1] / "infra/aws/template.yaml"
# Syntactically valid fixtures, not image references to deploy.
SAMPLES = {"ApiDigest": "sha256:" + "a" * 64, "WebDigest": "sha256:" + "b" * 64}


def evaluate(expr, params):
    """Only support this template's phase predicates. Fail on other functions."""
    if isinstance(expr, str):
        return expr
    if not isinstance(expr, dict) or len(expr) != 1:
        raise ValueError("Unsupported predicate")
    key, args = next(iter(expr.items()))
    if key == "Ref":
        return params[args]
    if key == "Fn::Not" and len(args) == 1:
        return not evaluate(args[0], params)
    if key == "Fn::Equals" and len(args) == 2:
        return evaluate(args[0], params) == evaluate(args[1], params)
    raise ValueError("Unsupported predicate")


def resolve(value, conditions, params):
    # Physical IDs and resource references stay symbolic.
    if isinstance(value, list):
        return [resolve(x, conditions, params) for x in value]
    if not isinstance(value, dict):
        return value
    if "Fn::If" in value:
        condition, yes, no = value["Fn::If"]
        return resolve(yes if conditions[condition] else no, conditions, params)
    if "Ref" in value and value["Ref"] in params:
        return params[value["Ref"]]
    if "Fn::Sub" in value:
        text = value["Fn::Sub"]
        for key, replacement in params.items():
            text = text.replace("${" + key + "}", replacement)
        return {"Fn::Sub": text}
    return {k: resolve(v, conditions, params) for k, v in value.items()}


def resources(template, **overrides):
    specs = template["Parameters"]
    if overrides.keys() - specs.keys():
        raise ValueError("Unknown parameter")
    params = {k: overrides.get(k, spec["Default"]) for k, spec in specs.items()}
    for key, value in params.items():
        spec = specs[key]
        if "AllowedValues" in spec and value not in spec["AllowedValues"]:
            raise ValueError(f"Invalid {key}")
        if "AllowedPattern" in spec and not re.fullmatch(spec["AllowedPattern"], value):
            raise ValueError(f"Invalid {key}")
    for rule in template["Rules"].values():
        if "RuleCondition" in rule and not evaluate(rule["RuleCondition"], params):
            continue
        for check in rule["Assertions"]:
            if not evaluate(check["Assert"], params):
                raise ValueError(check["AssertDescription"])
    flags = {k: evaluate(v, params) for k, v in template["Conditions"].items()}
    return {
        k: resolve(v, flags, params)
        for k, v in template["Resources"].items()
        if "Condition" not in v or flags[v["Condition"]]
    }


def changes(before, after):
    return {
        "add": sorted(after.keys() - before.keys()),
        "modify": sorted(
            k for k in before.keys() & after.keys() if before[k] != after[k]
        ),
        "remove": sorted(before.keys() - after.keys()),
        "total": len(after),
    }


def preview(template):
    base = resources(template)
    private = resources(template, Phase="private", **SAMPLES)
    public = resources(template, Phase="public", **SAMPLES)
    return {
        "empty_to_foundation": changes({}, base),
        "foundation_to_private": changes(base, private),
        "private_to_public": changes(private, public),
        "public_to_private": changes(public, private),
    }


def validate_local(body, template):
    # The emulator is optional. The normal preview never imports an AWS SDK.
    from verify_local_aws import DEFAULT_ENDPOINT, local_client, local_session

    with closing(
        local_client(local_session(), "cloudformation", DEFAULT_ENDPOINT)
    ) as cf:
        result = cf.validate_template(TemplateBody=body)
    defaults = {p["ParameterKey"]: p.get("DefaultValue") for p in result["Parameters"]}
    if defaults != {k: v["Default"] for k, v in template["Parameters"].items()}:
        raise ValueError("MiniStack parameter defaults differ")
    if "CAPABILITY_IAM" not in result.get("Capabilities", []):
        raise ValueError("Missing IAM capability")
    return "validated_parameters_and_iam_capability"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--ministack", action="store_true", help="Local ValidateTemplate"
    )
    args = parser.parse_args()
    body = TEMPLATE.read_text(encoding="utf-8")
    template = yaml.safe_load(body)
    result = {"real_aws": False, "template_diff": preview(template)}
    if args.ministack:
        result["ministack"] = validate_local(body, template)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
