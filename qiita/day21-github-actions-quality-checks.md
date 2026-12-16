# 【Day 21】GitHub Actionsでコードと記事の品質を確認する：テスト・ビルド・Markdown

シリーズ：**Next.js・Python・MiniStack・AWSで作る売上管理システム**

公開予定：2026年12月21日（日本時間）。開発・レビューとQiita公開は別に管理しています。

## はじめに

Day 20では、商品登録から売上の訂正・取消、集計、CSVまでを自動で確認できるようにしました。今回は、変更をGitHubへ送ったときにも同じチェックを実行できるようにします。

コードに加えて、記事のリンク切れやシェル例の構文も確認します。手元にだけ存在するファイルへリンクしていると、自分のPCでは読めても新しくcloneした読者には参照できないためです。

## この記事の到達点

- GitHub Actionsでlint・型・単体テスト・API仕様・本番ビルドを確認する
- MiniStackを起動してDay 20の実HTTP・画面E2Eを再利用する
- 公開対象のMarkdown・相対リンク・コード例・データファイルを確認する
- Actionsの権限と固定バージョン、テストデータ・成果物の扱いを決める
- CIの成功と、人手のレビュー承認・記事公開を分ける

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)、[Day 20完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day20)を参照してください。今回の[day21タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day21)はレビュー・PRマージ後に作成する予定で、現時点では未作成です。Qiita公開前にリンクを確認します。

公式資料と採用バージョンは2026年12月16日に確認しました。ローカルはmacOS arm64、GitHub側はubuntu-24.04を指定します。Node.js 24.22.2 / npm 11.19.1、Python 3.14.9 / uv 0.13.6、Next.js 16.4.6、MiniStack 1.5.33、Playwright Test 1.66.0は既存の固定版を使います。

## 1. qualityとe2eを分ける

ワークフローは`.github/workflows/ci.yaml`へ置きました。このファイルを用意したので、GitHubの「New workflow」でテンプレートを選ぶ作業は不要です。[GitHub Actionsのワークフロー構文](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)

```text
push / pull_request / 手動実行
  → quality
      Ruff・Pythonテスト・API仕様
      Biome・型・Nodeテスト・本番ビルド
      文書確認・actionlint
  → e2e（quality成功後）
      MiniStack・実HTTP・Chromeの画面操作
      結果JSONの保存・専用資源の後片付け
```

qualityは20分、e2eは15分を上限にします。qualityが失敗するとe2eはスキップされます。これは画面E2Eに成功した結果ではありません。

両ジョブで環境を準備し、`npm ci`と`uv sync --locked`で依存を導入します。API仕様の確認に使う`contracts`グループは、同期と実行の両方に指定します。

## 2. pushとPRで起動する

設定の抜粋です。

```yaml
"on":
  push:
    branches: [main, "feature/**", "docs/**"]
  pull_request:
    branches: [main]
  workflow_dispatch:
```

featureブランチのpushではそのコミットを、PRではGitHubが用意したマージ結果を確認します。同じ変更で両方の実行が作られる場合があります。タグpushは対象に含めません。[実行を開始するイベント](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)

同じブランチやPRへ続けて変更したときは、古い実行を中止するconcurrencyも設定しました。PR番号とブランチのrefsを別のグループとして扱い、異なるPRやmainの実行を同じ名前で中止しないようにします。

## 3. 権限とActionsを固定する

今回のCIに必要なのは、ソースを読んでテストする権限です。

```yaml
permissions:
  contents: read
```

checkoutでは`persist-credentials: false`を指定します。AWSの認証情報、OIDCのid-token、Qiitaのトークンを渡す設定は追加しません。CIからの配備や自動マージも行いません。

Actionsはタグを調べたうえで、公式タグが参照する40桁のコミットSHAへ固定しました。タグやバージョンのコメントも添え、更新時に採用版を追えるようにしています。[GitHubのActions利用に関する指針](https://docs.github.com/en/actions/reference/security/secure-use)

| Action | 採用版 |
| --- | --- |
| actions/checkout | v7.0.1 |
| actions/setup-node | v7.2.0 |
| astral-sh/setup-uv | v10.4.2 |
| actions/upload-artifact | v7.0.2 |

uvは0.13.6を指定し、取得時のチェックサムを必須にしました。Actionsの更新とアプリの依存更新は別に扱います。[setup-uvの設定](https://github.com/astral-sh/setup-uv)

## 4. 記事と文書も公開候補から確認する

`scripts/check_documents.py`はGitが認識する公開候補を取得します。私用ファイルが存在することを前提にせず、新規cloneでも同じ条件で実行できるようにしました。

特に、相対リンクは「ファイルが手元にある」だけでは成功にしません。リンク先も公開候補に含まれているかを確認します。Git対象外の運用台帳へリンクした場合はエラーにします。

| 確認 | 内容 |
| --- | --- |
| 相対リンク・画像 | 存在とGit対象、プロジェクト外や絶対パスの参照 |
| コードフェンス・表 | 閉じ忘れ、表の前の空行 |
| シェル例・workflowのrun | bash -nで構文を確認。例そのものは実行しない |
| JSON/YAML | データファイルとしての構文 |
| 公開対象 | 私用.env/台帳、個人パス、仮表記でないメール、キー/PAT/秘密鍵の代表パターン |

エラーはファイル名とコードだけで表示し、検出した値をそのままログへ出しません。20件の回帰テストで、壊れたリンク、手元にだけある私用ファイル、不正なシェル、フェンスやURL、コマンドを実行しないことなどを確認しました。

これはMarkdownの全仕様や文章の内容を検証するものではありません。参考形式リンク、見出しアンカー、Mermaidの表示、外部URLの疎通は別途レビューします。秘密情報の検出にも限界があるため、公開前の差分確認は続けます。

## 5. workflow自体をactionlintで確認する

YAMLとして読めるだけでは、Actionsの入力名や`${{ }}`の式が正しいとは限りません。actionlint 1.7.12で、ワークフローのキー、式、入力、依存関係も確認します。[actionlint公式資料](https://github.com/rhysd/actionlint/tree/v1.7.12)

`scripts/install_actionlint.py`で公式配布物を取得し、固定したSHA-256と一致してから`.tools/actionlint/`へ保存します。ローカルのmacOS arm64と、CIのLinux x86_64に対応させました。

今回は任意連携のShellCheck/pyflakesを無効にして環境差を避け、シェルの構文は文書チェッカーの`bash -n`で確認します。これだけでシェルの実行結果や安全性まで保証するとは扱いません。

## 6. Day 20のE2EをCIで再利用する

E2Eジョブは既存の`compose.yaml`と`verify_day20_e2e.py`を使います。固定したMiniStackイメージがLinux amd64とarm64の両方を持つことを確認しました。

ChromeはUbuntu 24.04 runnerに含まれるものを使い、実行時にバージョンをログへ出します。ブラウザーの版はrunnerの更新に伴って変わるため、アプリやPlaywrightと同じ意味で完全に固定されているとは扱いません。[Ubuntu runnerの構成](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md)

CIのCompose project名は実行ID・再実行番号を含めます。終了時は`always()`でそのprojectのコンテナとボリュームだけを削除します。このCI専用の削除コマンドを、手元の通常projectへ置き換えて実行しないよう手順書にも記載しました。

保存するartifactは`.cache/day20-e2e/result.json`の1ファイル、保持期間は7日です。パスワードJSON、.env、ログ、ブラウザー状態、trace、CSVをまとめてアップロードしません。

## 7. 手元でも確認する

作業ディレクトリは`sales-manager-dashboard/`、ターミナルCで実行します。プロジェクト内ツールが未導入の場合は[開発環境の手順](https://github.com/hirolisberger/sales-manager-dashboard/blob/day02/docs/DEVELOPMENT.md)を先に確認します。

```sh
git switch feature/day21
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
.tools/uv/bin/uv run --project apps/api --locked python scripts/install_actionlint.py
```

各行は別コマンドです。続けて、単体・仕様・文書とworkflowを確認できます。

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts -q
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
.tools/uv/bin/uv run --project apps/api --locked python scripts/check_documents.py
.tools/actionlint/actionlint -shellcheck= -pyflakes= .github/workflows/ci.yaml
```

これらはMiniStack・手動のAPI・Next.jsなしで実行できます。文書確認ではstatusがpassed、errorsが空配列となり、actionlintは成功時に通常何も出力しません。Ruff、Webのlint/型/Nodeテスト/ビルド、依存導入を含む全コマンドは`docs/DAY21_COMMANDS.md`へまとめました。

実接続試験はMiniStackを起動して実施します。手動のA/Bは不要で、専用APIと独立した本番ビルドを試験側が用意します。

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py
```

## つまずきを避けるために

- API仕様で`yaml`が見つからない場合は、contractsグループをsync/runの両方に付けたか確認します。
- ローカルの`npm ci`と直接の`npm run build`は、手動のNext.jsを止めてから実行します。CIの使い捨てrunnerには手動のdevサーバーはありません。
- GitHubでqualityが失敗したときは、e2eのskippedを成功と数えず、最初に失敗したstepを確認します。
- ワークフローのpushが権限不足で拒否された場合や、Actions自体が承認待ちの場合は、テスト失敗と分けて記録します。認証用トークンをログや会話へ貼る必要はありません。

今回は、最初のpushがPATのworkflow scope不足で拒否されました。ワークフローファイルをGitHubへ送るPATの権限と、CI内で使うGITHUB_TOKENのcontents:readは別の設定です。classic PATではworkflow scope、fine-grainedでは対象リポジトリのWorkflows書き込み権限を確認します。[GitHubのscope説明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)

権限を更新して再度pushすると、GitHub Actionsが自動で起動しました。[初回の実行](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/49803501382)では、qualityとMiniStackの起動が成功しました。続く実接続試験では、APIの確認と本番ビルドの後、画面テストで `Browser verification failed` が出ました。

Linuxでの動作を調べると、リポジトリの深い場所に置いた一時ディレクトリをChromeにも渡していました。[Chromiumの実装](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/browser/process_singleton_posix.cc)では、一時ディレクトリに通信用のソケットを作ります。[Linuxのソケットのパス名欄](https://man7.org/linux/man-pages/man7/unix.7.html)は108バイトです。パスが長くなりすぎる可能性があるため、LinuxでPlaywrightを起動するときだけ、短い専用ディレクトリを `TMPDIR` に指定しました。失敗時も削除されることと、macOSの設定が変わらないことをテストに追加しました。

## 今回の確認と次回

ローカルではPython652件（別途10 subtests）、Node524件、API仕様6グループ、Ruff、Biome、型、actionlint、文書確認が成功しました。実HTTP8項目と画面E2E4シナリオも、独立した本番ビルドを使って成功しました。

一時ディレクトリの変更後、[GitHub Actionsの再実行](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/49804640238)でも、Ubuntu 24.04上で2つのジョブが成功しました。初回のChrome内部のエラーまでは確認できていないため、パスの長さが原因だったとは断定できません。

GitHubの「Actions」で対象コミットを開き、「Lint, tests, build and documents」と「MiniStack and Chrome E2E」の両方に緑のチェックが付いていることを確認します。PR作成後は「Checks」で、mainに取り込んだ場合のテスト結果も確認します。

CIが成功しても、ユーザーのレビュー承認やQiita公開を自動で行うことはありません。次のDay 22ではAWSインフラをIaCで定義します。Day 21のレビュー承認・PRマージと開始指示を受けてから着手し、実アカウントを使う検証には準備したAWS認証情報を使用する予定です。
