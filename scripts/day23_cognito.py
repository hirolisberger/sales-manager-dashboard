"""Operator-only setup of the first demo admin in the private Day 23 user pool."""

import argparse
import getpass
import os
import re
import subprocess
import sys
import warnings

from day23_check_lambda import REGION, RESPONSE_ERRORS, aws, check_deployment

GROUP = "sales-demo-admins"
SERVICE = "cognito-idp"
INPUT_ERRORS = RESPONSE_ERRORS + (EOFError, getpass.GetPassWarning, KeyboardInterrupt)


def check_history():
    # CLI history, when enabled, can include API parameters. Never change profiles.
    result = subprocess.run(
        [
            "aws",
            "configure",
            "get",
            "cli_history",
            "--profile",
            os.environ["AWS_PROFILE"],
        ],
        capture_output=True,
    )
    if not (
        (result.returncode == 1 and not result.stdout and not result.stderr)
        or (result.returncode == 0 and result.stdout.strip() == b"disabled")
    ):
        raise SystemExit("AWS CLIの履歴記録が無効か確認してください。")


def read_password():
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        value = getpass.getpass("検証専用の新しいパスワード（非表示）: ")
        if not re.fullmatch(r"[!-~]{14,256}", value) or not all(
            re.search(pattern, value)
            for pattern in ("[A-Z]", "[a-z]", "[0-9]", "[^a-zA-Z0-9]")
        ):
            raise SystemExit(
                "空白なしの半角14〜256文字で、英大文字・小文字・数字・記号が必要です。"
            )
        if value != getpass.getpass("もう一度入力（非表示）: "):
            raise SystemExit("入力が一致しません。ユーザーは作成していません。")
        return value


def user_command(operation, pool, name, *args, query=None, pass_fds=()):
    # Use scalar parameters. --cli-input-json cannot reliably read a pipe.
    return aws(
        SERVICE,
        operation,
        "--user-pool-id",
        pool,
        "--username",
        "file:///dev/stdin",
        *args,
        query=query,
        input_bytes=name.encode(),
        pass_fds=pass_fds,
    )


def set_password(pool, name, password):
    # The username occupies stdin. The validated password fits in a separate
    # pipe (at most 256 ASCII bytes). Close the writer before the CLI reads it.
    read_fd, write_fd = os.pipe()
    with os.fdopen(read_fd, "rb") as reader:
        with os.fdopen(write_fd, "wb") as writer:
            writer.write(password.encode())
        user_command(
            "admin-set-user-password",
            pool,
            name,
            "--password",
            f"file:///dev/fd/{reader.fileno()}",
            "--permanent",
            pass_fds=(reader.fileno(),),
        )


def check_user(pool, name):
    state = user_command("admin-get-user", pool, name, query="[Enabled,UserStatus]")
    if state != [True, "CONFIRMED"]:
        raise SystemExit("ユーザーが有効かつCONFIRMEDであることを確認できません。")


def run(mode):
    pool = check_deployment()["UserPoolId"]
    if not re.fullmatch(rf"{REGION}_[A-Za-z0-9]+", pool):
        raise SystemExit("検証用のユーザープールを確認できません。")
    if aws(
        SERVICE,
        "get-group",
        "--user-pool-id",
        pool,
        "--group-name",
        GROUP,
        query="[Group.GroupName,Group.RoleArn]",
    ) != [GROUP, None]:
        raise SystemExit("グループ名またはIAMロールの関連付けが想定外です。")
    count = aws(SERVICE, "list-users", "--user-pool-id", pool, query="length(Users)")
    if type(count) is not int or count < 0:
        raise SystemExit("検証ユーザー数を確認できません。")
    print(f"{GROUP} / ユーザー数 {count}")
    if mode == "check":
        return
    if mode == "create" and count:
        raise SystemExit(
            "既存ユーザーがいます。追加や上書きはせず、--verify で確認してください。"
        )
    if not sys.stdin.isatty():
        raise SystemExit("対話式のターミナルで実行してください。")
    check_history()
    name = input("検証用の架空のユーザー名（個人情報は使わない）: ")
    if not re.fullmatch(r"[A-Za-z0-9_.+-]{1,128}", name):
        raise SystemExit(
            "検証用のユーザー名は半角英数字と . _ + - で指定してください。"
        )
    if mode == "create":
        password = read_password()
        # No RESEND or password reset path. Stop on every failed or ambiguous write.
        created = user_command(
            "admin-create-user",
            pool,
            name,
            "--message-action",
            "SUPPRESS",
            query="[User.Username,User.UserStatus]",
        )
        if created != [name, "FORCE_CHANGE_PASSWORD"]:
            raise SystemExit(
                "作成結果が想定外です。パスワード設定とグループ追加は中止しました。"
            )
        print("検証ユーザーを新規作成しました。")
        set_password(pool, name, password)
        del password
    check_user(pool, name)
    if mode == "create":
        user_command("admin-add-user-to-group", pool, name, "--group-name", GROUP)
    groups = user_command(
        "admin-list-groups-for-user", pool, name, query="Groups[].GroupName"
    )
    if groups != [GROUP]:
        raise SystemExit("所属グループが想定と異なります。登録状況を確認してください。")
    print(f"CONFIRMED / Enabled / {GROUP} OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--create", dest="mode", action="store_const", const="create")
    modes.add_argument("--verify", dest="mode", action="store_const", const="verify")
    parser.set_defaults(mode="check")
    try:
        run(parser.parse_args().mode)
    except INPUT_ERRORS:
        raise SystemExit(
            "処理を中断しました。再作成せず、先に登録状況を確認してください。"
        ) from None
