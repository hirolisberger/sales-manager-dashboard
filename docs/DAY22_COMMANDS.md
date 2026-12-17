# Day 22の動作確認手順

**すべてターミナルCの `sales-manager-dashboard/` で実行する。** ターミナルA（FastAPI）・B（Next.js）を起動する必要はない。ブラウザーで操作する新しい画面はない。AWS CLI、AWSログイン、アクセスキー、実アカウントの設定も不要。各コードブロックは上から1行ずつ実行し、エラーが出たらその行で止める。

[構成と費用・撤去方法](AWS_INFRASTRUCTURE.md)と[確認記録](DAY22_REVIEW.md)を併せて読む。手順1〜4だけでテンプレートと差分を確認できる。手順5でDockerを使う。

## 1. 作業場所とバージョンを確認する

```sh
git branch --show-current
export UV_CACHE_DIR="$PWD/.cache/uv"
.tools/uv/bin/uv --version
```

- 1行目でレビュー時のブランチが `feature/day22` か確認する。既に対象ブランチなら切り替え不要。別のブランチなら未保存の作業とGitの差分を確認してから `git switch feature/day22` で切り替える。完成タグをチェックアウトしている場合はブランチ名が空でもよい。
- 2行目でこのターミナルから使うuvのキャッシュをリポジトリ内へ指定する。シェルの設定ファイルは変更しない。
- 3行目の期待値は `uv 0.13.6`。手元はmacOS arm64、Python 3.14.9。ツール未導入なら[開発環境の手順](DEVELOPMENT.md)を確認する。

## 2. 検証用のパッケージを導入する

```sh
.tools/uv/bin/uv sync --project infra/aws --locked
.tools/uv/bin/uv sync --project apps/api --locked
```

1行目は `infra/aws/.venv` にCloudFormationの検査ツールを、2行目は `apps/api/.venv` にPyYAML、pytest、Boto3などをロックファイル通りに同期する。初回はパッケージの取得にネットワークを使う。手動のactivateやグローバルへのインストールは不要。

## 3. 東京リージョン向けの定義を確認する

```sh
.tools/uv/bin/uv run --project infra/aws --locked --offline cfn-lint --version
.tools/uv/bin/uv run --project infra/aws --locked --offline cfn-lint -r ap-northeast-1 -t infra/aws/template.yaml
```

1行目で `cfn-lint 1.63.0` を確認する。2行目の `-r` は対象リージョン、`-t` は[入力ファイル](../infra/aws/template.yaml)。`--offline` はuvのネットワーク利用を止める。通常、成功時の2行目は何も表示せずプロンプトに戻る。直後に `echo $?` を実行して `0` でも確認できる。

## 4. どのリソースが増減するかを確認する

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day22_infra.py
.tools/uv/bin/uv run --project apps/api --locked pytest scripts/test_day22_infra.py -q
```

1行目はテンプレートを読み、各段階の条件を評価してJSONを表示する。`"real_aws": false` と以下の `template_diff` を確認する。`add`・`modify`・`remove` はリソース名の配列。`total` は変更後の件数。

| 比較 | 追加 | 変更 | 削除 | 合計 |
| --- | --- | --- | --- | --- |
| empty_to_foundation | 10 | 0 | 0 | 10 |
| foundation_to_private | 6 | 0 | 0 | 16 |
| private_to_public | 5 | WebFunction | 0 | 21 |
| public_to_private | 0 | WebFunction | 5 | 16 |

最後の行では `FrontDoor` などが外れ、売上の `Sales`、CSVの `Exports`、利用者の `Users` は削除一覧に出ない。これは定義だけの比較。実際の削除や更新は行わない。

2行目は[Day 22のテスト](../scripts/test_day22_infra.py)を実行する。`23 passed` が目印。指定不足のイメージ、IAM権限の範囲、S3の非公開設定などを確認する。

## 5. MiniStackでもテンプレートを確認する

Docker Desktopを起動しておく。すでに同じプロジェクトのMiniStackがhealthyなら2行目からでよい。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day22_infra.py --ministack
```

- 1行目はMiniStackをバックグラウンドで起動し、正常になるまで待つ。`--env-file /dev/null` で既定の.envを読み込まない。
- 2行目で対象のコンテナが `healthy` で、ポート4566が `127.0.0.1` に公開されていることを確認する。
- 3行目は同じ差分に加え、ローカルの `ValidateTemplate` でパラメーター3件の既定値とIAMの確認が必要なことを照合する。最後に `"ministack": "validated_parameters_and_iam_capability"` が出れば成功。スタックの作成・売上データの初期化・ログイン操作は行わない。

この手順で新たに起動し、もう使わない場合だけ、次の1行で停止する。元から動いていた場合はそのままでよい。

```sh
docker compose --env-file /dev/null -f compose.yaml stop
```

## 6. 必要に応じて全体を確認する

```sh
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts -q
.tools/uv/bin/uv run --project apps/api --locked python scripts/check_documents.py
```

順番にPythonの静的検査、Python全体のテスト、公開候補の文書とデータファイルを検査する。期待値は `All checks passed!`、`675 passed` と別途10 subtests、文書検査の `status` が `passed`。WebとCI自体の確認は[Day 21の手順](DAY21_COMMANDS.md)も参照できる。Day 22を確認するときはブランチを切り替えずに進める。

## 途中で止まったら

- `cfn-lint` が見つからないときは手順2の1行目を確認する。`yaml` が見つからないときは2行目を確認し、手順4の実行先が `apps/api` か確認する。
- 4566番への接続エラーはDockerと手順5の `ps` を確認する。別プロジェクトのコンテナが使っている場合は勝手に消さない。AWSのキーを設定しても解決しない。
- AWSでの変更セット作成は手順に含めていない。次回は[事前準備](AWS_PREPARATION.md)に沿って対象、費用、権限、撤去方法を確認し、許可された操作だけを行う。
