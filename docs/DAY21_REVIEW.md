# Day 21：GitHub Actionsとコード・記事の品質確認

2026-12-16確認。Day 20のドキュメントレビュー・PRマージ完了とDay 21開始指示を確認した。[PR #19](https://github.com/hirolisberger/sales-manager-dashboard/pull/19)のマージは2026-12-16T20:54:19+09:00、mainはe9777d03db7b3913bf2143787ed35a1d73e372fc。提出5d2b256とツリー一致を確認。私用資料/envを保全してmainをff-only同期し、同マージへの注釈付き[day20タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day20)を作成・pushした。feature/day20を保持し、同mainからfeature/day21を作成した。

## 実装と成果物

- [.github/workflows/ci.yaml](../.github/workflows/ci.yaml)：Ubuntu 24.04、quality→e2eの2ジョブ、push/PR/手動実行、read権限、SHA固定、タイムアウト、専用Composeと結果JSONだけの保存。
- [check_documents.py](../scripts/check_documents.py)：Gitの公開候補からMarkdown・リンク・シェル・データ・代表的な公開除外項目を確認。
- [test_documents.py](../scripts/test_documents.py)：不正なリンク/フェンス/シェル/データ、非公開ターゲット、非実行、診断の非開示等の20件。
- [install_actionlint.py](../scripts/install_actionlint.py)：公式1.7.12の配布ハッシュを確認してプロジェクト内だけへ導入。
- [CI.md](CI.md)、[DAY21_COMMANDS.md](DAY21_COMMANDS.md)、[Qiita記事](../qiita/day21-github-actions-quality-checks.md)：構成、再現手順、記事。公開予定2026-12-21 JST。

Day 20までの業務処理・API仕様・Webソース/依存/ロック・Compose/infra・記事本文は変更しない。Day 20の完了記録を補完し、現在地とレビュー条件を更新する。AWS/Qiita操作は含まない。

## ローカルでの検証

macOS arm64、Node.js 24.22.2/npm 11.19.1、Python 3.14.9/uv 0.13.6、MiniStack 1.5.33、Google Chromeで確認。GitHub用Actionの採用版とSHA、actionlintのハッシュは2026-12-16に公式リリースから照合した。

| 対象 | 結果 |
| --- | --- |
| Python | `uv run --project apps/api --locked pytest apps/api/tests scripts -q`。652件成功、10 subtests成功。文書20件、ローカル境界4件、ブラウザー用一時ディレクトリの2件を含む |
| Node | 524件成功 |
| 静的確認 | Ruff、Biome89ファイル、TypeScript成功 |
| API仕様 | contractsグループを明示し、OpenAPI20操作を含む6グループ成功 |
| workflow | actionlint 1.7.12でキー/式/Actions入力など成功。runのbash -nも成功 |
| 実HTTP/E2E | Day 20の試験を再実行し、HTTP8項目とChrome4シナリオ、隔離した本番build/startと後片付け成功 |

uvはローカルの.tools/uv/bin/uv。コピーするコマンドは[手順書](DAY21_COMMANDS.md)を使用する。MiniStackイメージの固定digestにlinux/amd64・linux/arm64があることも公開manifestで確認した。GitHubのLinux実行の結果は下記に分けて記録した。

## レビューで確認すること

1. 手順書どおりに単体・静的・文書・workflow確認ができ、実接続試験ではMiniStackだけを用意すればよいこと。
2. quality成功後にe2eが動くこと。GitHubのActions/PR Checksで対象コミットと2ジョブの結果を確認できること。
3. AWS認証情報を使わず、CIから記事公開やmainへの自動マージを行わないこと。
4. artifactは結果JSON1本だけで、パスワードやログ・CSVを含めないこと。
5. 文書チェッカーの検査範囲と対象外、CIと人手レビューの役割が記事に説明されていること。

## 未確認事項と次回条件

実AWS、他OS/他ブラウザー、負荷、外部リンク・見出しアンカー・Mermaid表示は未検証。GitHubのbranch protectionなど必須チェック設定の変更は今回のワークフロー実装とは別の作業。新規cloneのGit対象だけでも動く文書チェックを用意したが、任意の認証情報や全Markdown仕様の検出を保証しない。

2026-12-16にレビュー承認済み。提出コミットは `234caa711a02e3a80f0adca31a6bbae6bb0448d4`。[PR #20](https://github.com/hirolisberger/sales-manager-dashboard/pull/20)のマージ後、mainをfast-forwardで同期し、提出版とマージコミット `f77e4e28ef0b5558fb63f3741263ebf1c89c6b8e` のツリー一致を確認した。[PRのCI](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/49807645491)と[mainのCI](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/49807679412)は成功。マージコミットへ注釈付き[day21タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day21)を作成・pushし、feature/day21も保持した。

## 2026-12-16のGitHub実行

1. 最初のpush（`e299f79`）はPATのworkflow権限不足で拒否された。権限の更新後に同じブランチをpushできた。トークンはリポジトリやActionsのSecretsへ登録していない。
2. [初回のCI](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/49803501382)（`e508b7f`）ではqualityが成功した。e2eはMiniStack起動後、実HTTP検証と本番ビルドを通過し、画面試験で `Browser verification failed` が発生した。結果の保存と専用Composeの削除は成功した。

### Linuxの画面試験の修正

初回のログにある作業パスに基づいて計算すると、従来の `TMPDIR` は103バイトになる。ここに `/SingletonSocket` を足すだけでも119バイトとなり、LinuxのUnixドメインソケットのパス名欄（108バイト）を超える。ブラウザーの詳細ログは公開していないため、初回の直接原因までは断定できない。

[検証スクリプト](../scripts/verify_day20_e2e.py)でLinuxのPlaywright子プロセスだけに短い一時ディレクトリを渡すよう変更した。認証情報の保存先、テストの期待値・件数、タイムアウト、macOSの設定は維持した。[回帰テスト](../scripts/test_day20_e2e.py)で、長い元パスからの隔離、所有者のみアクセス可、失敗時の削除とmacOSの既存設定を確認。修正後にローカルのRuff・Python全件とHTTP8項目・画面4シナリオ・後片付け5項目を再確認した。

### 修正後のGitHub Actions

[修正後のCI](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/49804640238)は `feature/day21` の `00984ff4fe37441660106f4f14c9dbcb553cff20` へのpushで自動起動し、2ジョブとも成功した。

| ジョブ | 結果 |
| --- | --- |
| Lint, tests, build and documents | 成功。依存の導入、Python、API仕様、Webと本番ビルド、公開文書、ワークフロー構文を確認 |
| MiniStack and Chrome E2E | 成功。MiniStack起動、実HTTP・画面テスト、結果保存、専用Composeの後片付けを確認 |

GitHubの公開APIで、対象コミットと全ステップの成功、結果のartifactが1件あることを確認した。保存対象は設定上 `result.json` だけで、GitHub上のZIPの中身は取得していない。以降の文書更新はテスト内容を変えない。

## 公開対象・再現性の確認

公開候補294ファイルをGitleaks 8.30.1の標準ルール、除外コメント無効・redact=100で検査し、検出0件。レビュー用パスワードの実値照合、個人パス/メール・代表的な秘密情報パターン、私用ファイルのGit除外も確認。私用資料/envは台帳の意図した更新を除いて開始時のハッシュと権限を保持した。検査は今回の公開候補を対象とし、全履歴や全種類の秘密情報の安全性を保証しない。

個人env・運用台帳・node_modulesがないGitアーカイブから一時Git作業ツリーを作り、文書チェッカーが成功することを確認して削除した。公開Markdown93本・相対522リンク・シェル314ブロックとworkflowのrun10ブロック・データ11ファイルの確認が成功。
