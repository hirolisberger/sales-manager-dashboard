"""Compare the private plan and its IAM policy offline. Stdout is for the shell."""

import json
import re
import sys
from urllib.parse import unquote

import yaml
from verify_day22_infra import TEMPLATE, resources


def prepare(plan, original, trust, account, api, web, api_digest, web_digest):
    def load(filename):
        return yaml.safe_load((TEMPLATE.parent / filename).read_text(encoding="utf-8"))

    if trust != load("cloudformation-trust.yaml"):
        sys.exit("専用ロールの信頼ポリシーが一致しません。")
    if not (
        re.fullmatch(r"[0-9]{12}", account)
        and re.fullmatch(r"sales-manager-dev-apiimages-[a-z0-9-]+", api)
        and re.fullmatch(r"sales-manager-dev-webimages-[a-z0-9-]+", web)
    ):
        sys.exit("アカウントまたはリポジトリ名が想定外です。")
    template = load("template.yaml")
    if isinstance(original, str):
        original = yaml.safe_load(original)
    if original != template:
        sys.exit("変更セットのテンプレートが手元のファイルと一致しません。")
    if (plan["Status"], plan["Execution"]) != ("CREATE_COMPLETE", "AVAILABLE"):
        sys.exit("変更セットが実行待ちではありません。")
    params = {"Phase": "private", "ApiDigest": api_digest, "WebDigest": web_digest}
    supplied = plan["Parameters"]
    if (
        len(supplied) != len(params)
        or {item["ParameterKey"]: item["ParameterValue"] for item in supplied} != params
    ):
        sys.exit("変更セットのPhaseまたはダイジェストが一致しません。")
    base = resources(template, Phase="foundation")
    private = resources(template, **params)
    expected = [
        ["Add", name, private[name]["Type"]] for name in private.keys() - base.keys()
    ]
    if len(expected) != 6 or sorted(plan["Changes"]) != sorted(expected):
        sys.exit("非公開構成の追加6件と一致しません。")

    policy = load("cloudformation-private-policy.yaml")
    return (
        json.dumps(policy, separators=(",", ":"))
        .replace("ACCOUNT_ID", account)
        .replace("API_REPOSITORY", api)
        .replace("WEB_REPOSITORY", web)
    )


if __name__ == "__main__":
    try:
        plan, original, trust, installed = json.load(sys.stdin)
        rendered = prepare(plan, original, trust, *sys.argv[1:-1])
        if sys.argv[-1] == "prepare":
            print(rendered)
        elif sys.argv[-1] == "registered":
            if isinstance(installed, str):
                installed = json.loads(unquote(installed))
            if installed != json.loads(rendered):
                sys.exit("登録済みの追加ポリシーが手元の案と一致しません。")
            print("verified")
        else:
            sys.exit("検査方法を確認してください。")
    except ValueError, KeyError, TypeError, OSError, yaml.YAMLError:
        sys.exit("AWSの応答または手元のYAMLを読み取れません。")
