# Day 22のAWS構成と検証記録

2026-12-16に着手し、2026-12-17に再検証（日本時間）。`feature/day22` で実装・記事作成を完了し、レビュー待ち。Qiitaは2026-12-22公開予定。AWSのアカウント参照、変更セット作成、配備、Qiita投稿は行っていない。

## レビューする順番

1. [Qiita原稿](../qiita/day22-aws-cloudformation-and-permissions.md)で、初期状態でアプリを公開しない理由と差分の読み方を確認する。
2. [ターミナルCの手順](DAY22_COMMANDS.md)で、東京向けの静的検査、段階ごとの差分、テスト、MiniStackでの確認を行う。
3. [CloudFormation定義](../infra/aws/template.yaml)と[設計・月額の試算・撤去手順](AWS_INFRASTRUCTURE.md)で、WebとAPIの権限分離、公開条件、データ保持を確認する。

## 確認した内容

手元の環境はmacOS arm64、Python 3.14.9、uv 0.13.6、MiniStack 1.5.33。新しい検査用の依存だけを [infra/aws](../infra/aws/pyproject.toml) に分離し、[uv.lock](../infra/aws/uv.lock) を固定した。アプリの依存、ローカルの認証・保存処理、画面は変更していない。

| 対象 | 結果 |
| --- | --- |
| cfn-lint 1.63.0 | 東京向け `ap-northeast-1` で終了コード0 |
| [ローカル差分](../scripts/verify_day22_infra.py) | 初期10件、非公開の関数構成16件、公開構成21件、非公開へ戻すと16件 |
| MiniStack | `127.0.0.1:4566` へValidateTemplateを実行。3パラメーターの既定値と `CAPABILITY_IAM` を照合し、オフラインと差分が一致 |
| [Day 22のテスト](../scripts/test_day22_infra.py) | 23件成功。下記の条件と照合 |
| Python全体 | Day 22を含む675件成功、別途10 subtests成功 |
| API仕様 | 既存の6グループが成功 |
| 静的検査 | Ruffの検査と新規2ファイルの書式、actionlintが成功 |
| 原稿との一致 | 記事の条件式・S3の権限をテンプレートと照合し、JSONの例をMiniStack検査時の差分と照合。シェルの各行も手順書に含まれることを確認 |

[CI](../.github/workflows/ci.yaml)にも、qualityでのcfn-lintと差分表示、e2eでのMiniStackの検査を追加。実AWSへの配備やAWS権限の付与は行わない。PR作成後に、そのPRのChecksでも2ジョブを確認する。

## 23件の内訳と注目点

- 12件は `private` と `public` のそれぞれで、APIとWebの各イメージに空文字、`latest`、不正な16進数を与えて拒否を確認する。
- 残り11件は既定構成、公開と取り消しの差分、未知の段階や条件式の拒否、データのキーと保持方針、S3の保護、Cognito、イメージと環境変数（2件）、実行ロールの範囲、HTTP APIからの呼び出し先、MiniStackの接続先を確認する。
- `private → public` で増えるのは `FrontDoor`、`WebIntegration`、`WebRoute`、`WebStage`、`AllowWebInvoke`。逆方向ではこの5件が削除候補になる。どちらも `WebFunction` の公開元設定が変わる。データに関する3リソースの置換・削除はこの比較に含まれない。
- スタック全体の削除は別操作。通常削除時に業務テーブル・CSVバケット・ユーザープールを残す設計のため、権限と継続費用を個別に確認する。

## 未確認事項と次の条件

静的比較では仮のイメージダイジェストを使い、リソース参照は記号のまま扱う。実際のイメージ、既存スタック、置換の有無、サービス制限、IAMの許可結果、ロールバック、請求額は未確認。MiniStackでもスタックを作成していない。

AWS用のコンテナ作成、WebからのLambda呼び出し、共有セッション、HTTPSとCookie、Cognito/JWKS、署名鍵の共有はDay 23の作業。現状はlocal/testの制限を維持し、アプリは実AWSで稼働しない。Day 22のレビュー承認とPRマージ後に `day22` タグを作成する。Day 23は開始指示を受けてから進め、実AWSの操作は[事前準備](AWS_PREPARATION.md)と対象・費用・権限・変更内容の確認を経て許可範囲で行う。
