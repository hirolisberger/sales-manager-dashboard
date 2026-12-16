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
| Python | `uv run --project apps/api --locked pytest apps/api/tests scripts -q`。650件成功、10 subtests成功。文書20件と既存のローカル境界4件も対象 |
| Node | 524件成功 |
| 静的確認 | Ruff、Biome89ファイル、TypeScript成功 |
| API仕様 | contractsグループを明示し、OpenAPI20操作を含む6グループ成功 |
| workflow | actionlint 1.7.12でキー/式/Actions入力など成功。runのbash -nも成功 |
| 実HTTP/E2E | Day 20の試験を再実行し、HTTP8項目とChrome4シナリオ、隔離した本番build/startと後片付け成功 |

uvはローカルの.tools/uv/bin/uv。コピーするコマンドは[手順書](DAY21_COMMANDS.md)を使用する。MiniStackイメージの固定digestにlinux/amd64・linux/arm64があることも公開manifestで確認した。ローカル成功だけでGitHubのLinux実行を成功とは扱わず、GitHubの実行結果は提出後に末尾へ記録する。

## レビューで確認すること

1. 手順書どおりに単体・静的・文書・workflow確認ができ、実接続試験ではMiniStackだけを用意すればよいこと。
2. quality成功後にe2eが動くこと。GitHubのActions/PR Checksで対象コミットと2ジョブの結果を確認できること。
3. AWS認証情報を使わず、CIから記事公開やmainへの自動マージを行わないこと。
4. artifactは結果JSON1本だけで、パスワードやログ・CSVを含めないこと。
5. 文書チェッカーの検査範囲と対象外、CIと人手レビューの役割が記事に説明されていること。

## 未確認事項と次回条件

実AWS、他OS/他ブラウザー、負荷、外部リンク・見出しアンカー・Mermaid表示は未検証。GitHubのbranch protectionなど必須チェック設定の変更は今回のワークフロー実装とは別の作業。新規cloneのGit対象だけでも動く文書チェックを用意したが、任意の認証情報や全Markdown仕様の検出を保証しない。

Day 21の実装・記事がそろい検証を終えたらレビュー待ちにする。承認前にmainマージ・day21タグ・Day 22へ進まない。AWS認証は[準備ガイド](AWS_PREPARATION.md)のとおりDay 22の実アカウント参照から必要で、今回は使用していない。
