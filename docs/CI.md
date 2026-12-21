# GitHub Actionsによる品質確認

2026-12-16確認。設定は[ci.yaml](../.github/workflows/ci.yaml)、手元の手順は[DAY21_COMMANDS.md](DAY21_COMMANDS.md)、結果は[DAY21_REVIEW.md](DAY21_REVIEW.md)。AWS認証情報とQiitaのトークンは使わない。

Day 22から[インフラの検査](DAY22_COMMANDS.md)も実行する。qualityでは `infra/aws` だけにcfn-lintを導入し、東京向けの構文と各段階の差分を調べる。e2eでは既存のAPI用の依存を使い、ジョブ専用MiniStackのCloudFormation APIでパラメーターとIAMに関する応答を確認する。スタックの作成は行わない。

Day 23で[WebとAPI間のイベント形式・共有セッションの試験](../scripts/verify_day23_lambda.py)をe2eに追加した。ジョブ内のMiniStackを使い、LambdaのInvokeはプロセス間通信で代替する。AWS向けイメージのビルドと実AWSへの操作はCIに含めていない。

## 実行のタイミング

- main、feature/**、docs/**へのpush。
- main向けpull_request。GitHubが用意するマージ結果を対象に実行する。
- workflow_dispatchによる手動実行。GitHubの手動実行画面は既定ブランチへのワークフロー反映後に使う。

タグpushは対象に含めない。同じブランチまたは同じPRで新しい実行が始まると、前の実行を中止する。ブランチpushとPRは別グループなので両方が動く場合がある。PR番号とrefsを使い、別のPRがmainの実行を同じ名前で中止しないようにする。

`pull_request_target`、AWSへの配備、Qiita投稿、レビュー承認・自動マージは行わない。CIの成功を確認した後も、ユーザーの明示的なレビュー承認が必要。

## 2つのジョブ

| ジョブ | 内容 | 実行環境・制限 |
| --- | --- | --- |
| quality | Ruff、Pythonテスト、API仕様、CloudFormationと段階別の差分、Biome、型、Nodeテスト、本番ビルド、文書、actionlint | ubuntu-24.04・20分上限 |
| e2e | MiniStack起動、ValidateTemplate、Day 20のHTTP8項目とChrome E2E4シナリオ、結果保存、専用Composeの削除 | quality成功後・ubuntu-24.04・15分上限 |

両ジョブでcheckout→Node→uv→固定依存の導入を行う。Node 24.22.2は.nvmrc、Python 3.14.9は既存プロジェクトとそろえ、uv 0.13.6・npm 11.19.1も固定する。CI内のnpm更新は使い捨てrunnerにだけ行い、手元でグローバルのnpmを更新する手順にはしない。

Pythonは`uv sync --locked`、Webは`npm ci`で導入する。API仕様のPyYAML等はinfra/local-awsのcontractsグループをsync/runの両方へ指定する。今回、既存のAPI/Web依存やロックは変更しない。

E2EはDay 20の[scripts/verify_day20_e2e.py](../scripts/verify_day20_e2e.py)を再利用する。APIとNext.jsは専用ポート、Webは独立した本番ビルドを使う。Google ChromeはGitHubのUbuntu 24.04 runnerに含まれるものを使用し、バージョンをログへ出す。ブラウザーの版はrunnerの更新に伴って変わる。MiniStackの既存digestはlinux/amd64・linux/arm64を持つイメージindexであることを確認した。

Linuxでは、Chromeが作るUnixドメインソケットのパスを短く保つため、Playwrightを起動するときだけ `TMPDIR` に `/tmp/pw-…` を指定する。実行ごとに所有者専用の一時ディレクトリを作り、試験が失敗しても終了時に削除する。認証用JSON・ビルド・試験結果の保存先は従来どおり。macOSでは従来の隔離ディレクトリを使う。

Composeのproject名は`ci-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`。終了時はalways条件でそのprojectのコンテナ・ボリュームだけを削除する。**このCI専用のdown --volumesを、手元の通常Composeへ置き換えて実行しない。** ローカルの既存データを消す手順ではない。

## Actionsと構文検証ツール

| 対象 | 採用版 | 固定方法 |
| --- | --- | --- |
| actions/checkout | v7.0.1 | 公式タグが参照する40桁コミットSHA |
| actions/setup-node | v7.2.0 | 同上 |
| astral-sh/setup-uv | v10.4.2 | 同上。uv取得時のチェックサムを必須にする |
| actions/upload-artifact | v7.0.2 | 同上 |
| actionlint | 1.7.12 | 公式配布物のSHA-256をscripts/install_actionlint.pyへ固定 |

[install_actionlint.py](../scripts/install_actionlint.py)はmacOS arm64とLinux x86_64に対応する。アーカイブのハッシュを照合してからバイナリ1本を.tools/actionlintへ保存する。全体のtar展開やシステム領域への導入はしない。actionlintではYAMLのキー、式、Actions入力、依存などを検証する。任意連携のShellCheck/pyflakesは無効にして環境差を避け、runのシェル構文は後述のbash -nで確認する。

## 文書チェックの対象と範囲

[check_documents.py](../scripts/check_documents.py)はGitの公開候補（追跡中と無視されていない未追跡ファイル）だけを確認する。私用の.envや運用台帳を読み込む前提にせず、新規cloneでも実行できる。

| 確認 | 検出する例 |
| --- | --- |
| 相対リンク・画像 | 存在しないファイル、Git対象にない私用資料、ローカル絶対パス、プロジェクト外への参照 |
| フェンス・表 | 閉じていないバッククォート/チルダのフェンス、表の前の空行不足 |
| シェル例・workflowのrun | bash -nによる構文エラー。例のコマンド自体は実行しない |
| JSON/YAML | JSON・YAMLとしての構文エラー。API仕様は別途OpenAPI検証も実行 |
| 公開ファイル | 私用台帳/実.envの混入、個人のmacOSパス、仮ドメイン以外のメール、AWSキー/PAT/秘密鍵の代表的パターン |
| Qiita原稿 | 現在採用していないメタデータ形式の混入 |

診断はリポジトリ内のファイル名とエラーコードだけを表示し、問題の本文・認証情報を再掲しない。結果JSONは.cache/day21-documents.jsonへ保存する。20件の回帰テストで、私用ファイルが手元にだけ存在する場合のリンク、URL/フェンス/シェル不正、情報を含めない診断、コマンド非実行などを確認する。

これはMarkdown全仕様の検査やリンク先のネット接続確認ではない。参考形式リンク、見出しアンカーの存在、Mermaidの表示、外部HTTPの到達性は検証しない。秘密情報も代表パターンの確認で、全種類の検出は保証しない。公開前には引き続き差分と秘密情報検査を行う。

## CIへ渡す権限と保存するもの

GITHUB_TOKENはcontents: readのみ。checkoutのpersist-credentialsをfalseにし、ソースからGit認証情報を使い回さない。AWSの資格情報、OIDC用id-token、Qiita/PATのSecretsをジョブへ渡す設定はない。依存キャッシュの共有は有効にしていない。

成果物は.cache/day20-e2e/result.jsonの1ファイルだけを7日間保持する。隠しディレクトリを含める指定も、この正確なファイルパスに限定する。.cache全体、パスワードJSON、.env、ログ、trace、動画、ブラウザー状態、売上CSVはアップロードしない。失敗時に結果ファイルがなければartifactは警告し、元の失敗をCI成功へ置き換えない。

## 結果の見方

GitHubのActionsで対象コミットのCIを開き、qualityとe2eの両方がsuccessであることを確認する。qualityが失敗するとe2eはskippedとなるため、E2E成功とは扱わない。PRではChecksからマージ結果の実行も確認する。

GitHubの設定や初回/fork実行の承認が原因で待機する場合は、アプリの試験失敗と区別する。必須チェックとしての登録はリポジトリ側の設定であり、ワークフローを置くだけで自動マージ防止の全設定が完成するわけではない。

今回のローカル・GitHub実行の対象コミット、成功/失敗、実行URLは[確認記録](DAY21_REVIEW.md)へ残す。手順書や原稿の変更だけでQiitaを更新しない。
