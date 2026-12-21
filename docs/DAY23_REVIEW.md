# Day 23の検証記録

2026-12-21（日本時間）。`feature/day23` はレビュー承認・マージ済み。[実環境](DAY23_AWS.md)でログイン・ログアウトとログイン前のメニュー非表示を確認した。商品登録とCSV処理に失敗し、Webの公開を停止した。[修正版API](DAY23_API_UPDATE.md)は[ローカル検証](DAY23_COMMANDS.md)後、非公開のままLambdaに配備した。更新用の一時権限は解除済み。再公開後、商品登録、CSV出力、CSV取り込みを含む7項目が成功した。検証後にCloudFormationで非公開への更新完了を確認した。停止後の照会でも非公開の16件が一致し、公開用リソースは0件だった。[Qiita原稿](../qiita/day23-ministack-to-aws-lambda.md)の公開予定日は2026-12-23。

## レビューする順番

1. [記事](../qiita/day23-ministack-to-aws-lambda.md)で、MiniStackと実AWSで結果が異なった理由、修正版の再検証、公開停止の流れを確認する。
2. [APIの認証処理](../apps/api/src/sales_manager_api/auth.py)と[回帰試験](../apps/api/tests/test_lambda_handler.py)で、配備時の条件と認証・店舗境界を確認する。
3. [実環境手順](DAY23_AWS.md)とこの記録の「再検証後の公開停止」で、維持する基盤と権限、未確認事項を確認する。レビューのための再公開や再配備は不要。

## ローカルで確認できたこと

| 検査 | 確認結果 |
| --- | --- |
| Python | 946件成功と別途10 subtests（Bashとzshがある環境）。うち[Lambda向け追加試験](../apps/api/tests/test_lambda_handler.py)20件 |
| Web | Node 529件成功。うち[デプロイ設定、Origin、セッション、同期呼び出し](../apps/web/tests/aws-runtime.test.ts)5件。型検査、Biome成功 |
| 既存API仕様・静的検査 | 仕様6グループ、Ruff、actionlint、東京向けcfn-lintが成功 |
| [サービスロールの準備](DAY23_AWS.md) | 信頼ポリシーをYAMLに統一した。zshとBashでAWS CLIをテスト用の関数に置き換え、変換後の内容が移行前と一致し、ファイルがない場合とYAML構文エラー時には作成処理を呼ばないことを確認した。SDKの入力定義と待機条件も照合した。実AWSで専用ロールが使われたことは失敗イベントで確認 |
| [初回権限・変更セット・ECR送信前の確認](../scripts/test_day23_aws.py) | PythonのうちBash・zsh各74件。[修正版の手順](DAY23_API_UPDATE.md)について正常系、送信失敗、ポリシーの指摘、計画IDの不一致を各シェルで検査。公開失敗後の再開時にロールバック完了、非公開への復帰、公開元の出力なし、東京のAPI Gateway v2が0件の条件を検査した。信頼先の不一致、既存ポリシー、変更セットの候補数・状態・差分、作成途中、出力の欠落、別の送信先、古い変数の破棄などを模擬応答で検査した。修正後のシークレット名とIAMリソース指定の一致、旧テンプレートでの停止、提出テンプレートの文字列・オブジェクトでの照合を確認。初回ポリシー案を架空のロールに組み込んでcfn-lintが成功。手順書の検査と送信も両シェルでAWS CLIとDockerを関数に置き換えて確認。非公開の追加案はタグ・イメージ・信頼先・既存権限・計画差分の不一致などで止まることを検査し、初回と追加案を組み込んだ架空のロールでcfn-lintが成功 |
| [変更セットのCLI手順](DAY23_AWS.md) | AWS CLIを模擬し、手順書のシェルブロックをBashとzshで各12件検査。初回・非公開の更新・公開の更新について、差分確認で停止、実行と完了待ち、IDの不一致、計画作成待ち失敗の分岐を確認した。さらに非公開配備と公開・停止の手順を分けた後、各13件を模擬検査。未照合のIDや切り替わったIDによる実行、基盤からの直接公開を防ぐことを確認した。実AWSでは基盤の作成と非公開への更新に成功。最初の公開更新はロールバックしたが、タグ付け権限の修正後に公開への更新が成功。初回と再公開後のどちらも停止更新が完了 |
| [非公開のLambda確認](../scripts/test_day23_check_lambda.py) | Pythonのうち12件。AWS CLIを模擬し、APIはテスト設定のFastAPIとMangum、Webは架空の応答を使用。設定照会と呼び出しの分離、認証拒否、誤ったイメージや公開設定での停止、関数エラー、応答ファイルの削除を確認 |
| [検証ユーザーの準備](../scripts/test_day23_cognito.py) | Pythonのうち19件。Cognitoの応答を模擬し、初回作成の順序とSDKの入力定義、照会時の書き込みなし、既存ユーザー・想定外のグループ・履歴記録有効時の停止、パスワードを引数や画面に出さないこと、エラー時の中断、終了コードの表示、パイプの解放を確認。ブラウザーでの結果は下記参照 |
| CognitoのCLI入力 | macOSのAWS CLI 2.32.3、架空の入力、署名なし、接続先を `127.0.0.1` の模擬サーバーに固定。旧 `get-group` は `--cli-input-json file:///dev/stdin` で `Invalid JSON received`、終了コード252、受信0件。パラメーターを個別指定した修正版は照会2件、作成手順7件、所属確認4件の要求内容と順序が一致。非公開配備の確認部分と端末入力は模擬した |
| [公開用ポリシー案の検査](../scripts/test_day23_web.py) | Pythonのうち72件。差分不一致時の出力の匿名化と、不完全な変更情報でも処理を止めることを確認。非公開でのAPI更新と一時ポリシーの照合も確認。旧版からの差分がステージ作成時のタグ付け1件に限られること、権限の拡大や登録済みポリシーの変化を検出して止まることを確認。直近の更新だけを対象にした失敗理由の分類と識別情報の除外、ロールバック後の新しい計画の照合と実行済み計画の拒否を確認した。変更セットID、対象スタック、状態、ダイジェスト、提出テンプレート、差分、既存APIや専用ロールの想定外の状態で中止することを確認。公開用ポリシー本文の一致・不一致も検査。旧案を組み込んだ架空のロールで東京向けcfn-lintが成功。修正案を組み込んだ架空のロールでは `W3037` が1件。配備用 `template.yaml` 単体は成功。BashとzshでCLIと照合処理を模擬。公開と停止の手順を分けた後、各43項目で修正後の新規変更セット作成と照合、待機失敗時の中断、修正案の再照合・不一致時の中止、照会、登録と実行の分離、ID変更時の停止、待機失敗時の扱い、認証エラー後の再照合、診断手順、ログインURLの表示を確認 |
| [関数間の受け渡し](../scripts/verify_day23_lambda.py) | Web側のInvokeをプロセス間通信に置き換えて検査。MangumからFastAPIへ渡し、実際のMiniStackで業務シナリオ8件成功 |
| [セッション](../scripts/day23_sessions.mjs) | MiniStackの一時テーブルで異なる2クライアントから作成・取得・削除・削除後の参照を確認 |
| [従来の結合検査](../scripts/verify_day20_e2e.py) | ローカルHTTP 8項目、Chrome本番ビルド4シナリオ成功。1365pxと390px |
| [コンテナ](../scripts/verify_day23_images.sh) | linux/amd64で両方ビルド成功。外部ネットワークなし、読み取り専用でAPIのヘルスチェック・設定不足の拒否、Webのログイン画面・静的CSV・Originなしの拒否を確認 |
| 依存 | npm ciを空の一時ディレクトリで確認。既存のsemver 7.8.5の[アドバイザリ](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)に対応し、ロックを7.8.6に更新。npm audit --omit=devの再検査は検出0件 |

初回のコンテナ検査ではセッションCookieがない場合にもAWS設定の読み込みが走り、ログイン画面でエラーが出た。Cookieがなければ未ログインを返すように修正し、依存更新後にも再ビルドして再確認した。

検証専用のComposeプロジェクトで作成したMiniStack、ボリューム、一時テーブル、バケット、ユーザープール、E2E用の一時サーバーを片付けた。通常のComposeプロジェクトのデータは操作していない。配備候補のローカルイメージ2本は保持している。

## 実装上の確認点

- [APIのエントリーポイント](../apps/api/src/sales_manager_api/lambda_handler.py)だけが実AWSの設定を照合して署名鍵を取得する。ローカル実行で `APP_ENV=aws` だけを指定しても認証は有効にならない。
- [Webからの呼び出し](../apps/web/src/lib/aws-runtime.ts)は宛先関数を固定し、SDKでの自動再試行を抑える。APIへの転送は許可したヘッダーだけに絞る。セッションIDのハッシュで取得し、TTLの削除を待たずに期限を判定する。
- [API用](../infra/aws/api.Dockerfile)と[Web用](../infra/aws/web.Dockerfile)のイメージを別々に作り、ビルド対象ファイルを制限した。ECRの2イメージと、両関数の配備後のイメージURIを検証担当者が照合済み。
- 実AWSでの試験は専用の架空データに限る。初回パスワード変更・追加チャレンジはアプリの外で解決する必要がある。ログイン回数制限はプロセスごとで、全実行環境を通じた制限は未実装。

## 実AWSの準備と残る確認

- [x] 検証担当者がAWS CLIでブラウザーログインし、STSで対象アカウントと利用者を照合した。リージョンは東京。接続先の識別情報は記録しない。
- [x] Day 25の作業完了まで環境を保持する方針を確認した。AWS Budgetsの設定は今回の作業に含めない。
- [x] 検証担当者がセッション期限切れ後に再ログインし、東京のスタックを照会した。`ValidationError` と `does not exist` を確認。IAMのロール照会も `NoSuchEntity` で、指定名のスタックとサービスロールはどちらも見つからなかった。
- [x] その後、検証担当者の照会でサービスロールの管理ポリシー・インラインポリシーは各0件。変更セットは1件で `CREATE_COMPLETE` / `AVAILABLE`。スタックは `REVIEW_IN_PROGRESS`、出力キーは `null` だった。
- [x] レジストリへのログイン後に `None` を含むイメージ名をDockerが拒否した。今回のコマンドでイメージの送信はできていない。手順書にスタック完了確認と送信先の再取得を追加した。
- [x] 検証担当者が[信頼ポリシー](../infra/aws/cloudformation-trust.yaml)との一致と既存ポリシー0件を確認し、[初回アクセス許可案](../infra/aws/cloudformation-foundation-policy.yaml)をIAM Access Analyzerで検査した。結果は `[]`（指摘0件）。この静的検査だけでは実行時の権限は判断できない。
- [x] 検証担当者が初回ポリシーを付与し、専用ロールのインラインポリシー一覧で `SalesManagerFoundation` の登録確認が `true` になった。
- [x] 検証担当者が初回変更セットを照合し、`foundation / CREATE_COMPLETE / AVAILABLE / 追加10件一致（未実行）` を確認。操作、論理ID、種類が一致した。スタックは作成前。
- [x] 照合後のスタック再照会は `REVIEW_IN_PROGRESS`、出力キーは `null`。この時点で作成開始は確認できていない。
- [x] 初回の実行時に `CursorKey` で `secretsmanager:CreateSecret` が `AccessDenied`。検証担当者の照会でスタックは `ROLLBACK_COMPLETE`、7件の `CREATE_FAILED` を確認。失敗件数だけでは独立した原因の数は分からない。
- [x] ポリシーの許可範囲を広げず、`CursorKey` の名前にスタック名を含めた。変更セット照合に `GetTemplate` を追加し、同じ10件でも提出した設定が手元と異なれば停止する。
- [x] 検証担当者の追加照会で `CursorKey` 以外の6件は作成キャンセル、一覧の7件全てが `DELETE_COMPLETE`。スタック自体は `ROLLBACK_COMPLETE`。この時点ではキャンセルされたリソースの作成権限は未確認だった。
- [x] 検証担当者から失敗したスタックの削除完了の報告を受けた。既存の専用ロールとインラインポリシーは再利用する。
- [x] 修正後に検証担当者が東京のスタックを照会し、`CREATE_COMPLETE` と出力キー `UserPoolId`、`ApiRepository`、`WebRepository` を確認した。アクティブな変更セットの一覧は `[]`。出力値は記録しない。
- [x] 検証担当者が `private` の変更セットで `CREATE_COMPLETE` / `AVAILABLE` を確認。APIとWebの関数、ロググループ、実行ロールの計6件がすべて `Add`。変更・削除なし。
- [x] [手順4](DAY23_AWS.md)で検証担当者が東京の基盤からECR 2件の送信先を照合し、タグのダイジェストが手元の値・変更セットと一致することを確認。提出テンプレートと追加6件も一致。[追加ポリシー案](../infra/aws/cloudformation-private-policy.yaml)のIAM Access Analyzerの静的検査結果は `[]`（指摘0件）。
- [x] 検証担当者が追加ポリシーを登録し、`SalesManagerPrivate` の名前の照会で `true` を確認した。
- [x] 非公開の計画を反映する前に `public` の計画を作成したところ、公開経路を含む追加11件が表示された。実行せずに選択を解除した。再照会でスタックが `CREATE_COMPLETE` / `foundation`、出力キー3件で `WebOrigin` なし。実行待ち2件のうち `private-` で始まる候補が1件あることを確認した。
- [x] 検証担当者が `day23_review_private` で `foundation → private` の `CREATE_COMPLETE` / `AVAILABLE` を再確認した。追加6件・ECR・テンプレート・登録済み追加ポリシー本文が一致。この時点では変更セットは未実行。
- [x] 検証担当者が6件を反映し、スタックが `UPDATE_COMPLETE` / `private` になった。出力キーは `UserPoolId`、`ApiRepository`、`WebRepository` の3件。`WebOrigin` はない。
- [x] [設定照会](../scripts/day23_check_lambda.py)でAPIとWebの両関数が `Active` / `Successful`。イメージと実行ロールのパス・名前の接頭辞が一致し、関数URLは両方とも0件だった。
- [x] 2026-12-20に検証担当者が `--invoke` で両関数を直接呼び出した。APIの `GET /health` は200、未認証の `GET /products` は401、Webの `GET /login` は200で、いずれも本文の検査を通過した。この時点ではブラウザー経由のログインは未検証。
- [x] 2026-12-20に検証担当者がスタック出力のユーザープールをAWS CLIで照会し、`get-group` で `sales-demo-admins`、`list-users` でプール全体のユーザー数0人を確認した。
- [x] 検証担当者が初回作成を試したところ、両関数の確認後に `cognito-idp get-group: AWS CLI error` で停止した。ユーザー作成の呼び出しには到達していない。実環境の終了コードは旧版で非表示のため不明。
- [x] 修正後、検証担当者が[検証ユーザーの確認手順](DAY23_AWS.md)の `--verify` でユーザープール内の人数1人、`CONFIRMED` / `Enabled` / `sales-demo-admins` 所属を確認。ユーザー名は記録しない。この時点ではブラウザー経由のログインは未確認。
- [x] `private` から `public` への変更セットは `CREATE_COMPLETE` / `AVAILABLE`。`AllowWebInvoke`、`FrontDoor`、`WebIntegration`、`WebRoute`、`WebStage` の追加5件と `WebFunction` の変更1件。置換・削除なし。未実行。
- [x] 検証担当者が東京のAPI Gateway v2のAPI数0件、専用ロールの管理ポリシー0件、インラインポリシー2件（`SalesManagerFoundation`、`SalesManagerPrivate`）を確認した。
- [x] 2026-12-20に検証担当者が `day23_prepare_web_policy` で追加5件・変更1件・置換なしを再確認し、[公開用の追加ポリシー案](../infra/aws/cloudformation-web-policy.yaml)の初版（タグ付け権限の追加前）に対するIAM Access Analyzerの結果 `[]`（指摘0件）を確認した。この時点では権限は未付与。
- [x] 2026-12-20に検証担当者が `SalesManagerWeb` を専用ロールへ登録した。`day23_review_web` で追加5件・変更1件・置換なし、登録済みのポリシー本文一致を確認。変更セットは未実行。
- [x] 検証担当者が検証用の公開を許可し、実行開始から約60分を目安に手順6で手動停止する方針を選択。非公開の基盤はDay 25まで維持する。
- [x] 検証担当者から `CreateOAuth2Token` の `ValidationException` を受領。エラーが出た工程とトークン交換失敗の原因は未特定。実行要求の受理はこの出力だけでは判断できない。
- [x] 2026-12-20に検証担当者が認証エラー後の状態を照会。`UPDATE_COMPLETE` / `private` で出力は `UserPoolId`、`ApiRepository`、`WebRepository` のみ。`WebOrigin` なし。
- [x] 認証エラー後の `day23_review_web` で既存の公開用変更セットが実行待ちであることを確認。追加5件・変更1件・置換なしで、登録済みの公開用ポリシーと一致した。
- [x] 検証担当者の実行で公開の更新要求が受理された後、待機中に `UPDATE_ROLLBACK_COMPLETE` を検出。公開への更新は失敗した。
- [x] ロールバック後、`private`、`WebOrigin` 0件、東京のAPI Gateway v2が0件。`WebStage` 作成時に専用ロールがステージ一覧への `apigateway:TagResource` を許可されず失敗した。
- [x] 既存の `SalesManagerWeb` と修正案の差分は `TagWebStageOnCreate` 1件。東京の `describe-type` で作成権限は `apigateway:POST` と `apigateway:TagResource`。Access Analyzerは追加した `Statement[7].Action` のみに `ERROR / INVALID_ACTION` を報告した。
- [x] 検証担当者が `SalesManagerWeb` を更新。変更前はステージ作成時のタグ付け1件だけが差分で、更新後に登録したポリシー本文が修正版と一致した。スタックは `private` のまま。
- [x] 2026-12-20に検証担当者が修正版との一致を再確認して新しい変更セットを作成。`day23_review_web` で追加5件・変更1件・置換なしと公開用ポリシーの一致を確認した。この照合時点では未実行。
- [x] 2026-12-20に検証担当者が新しい変更セットを実行。`UPDATE_COMPLETE` / `public` と出力キー `UserPoolId`、`ApiRepository`、`WebOrigin`、`WebRepository` を確認した。公開URLや識別子の値は記録しない。
- [x] 検証担当者がブラウザーでログイン、ログアウト、ログイン前の左メニュー非表示を確認した。商品登録では保存結果を確認できない旨が表示された。CSV処理も失敗した。実際のHTTPステータスやCSVで失敗した操作の詳細は未取得。
- [x] 2026-12-21に検証担当者が `UPDATE_COMPLETE / private`、`WebOrigin` 0件、東京のAPI Gateway v2が0件と報告。直近のスタック更新に失敗イベントなし。基盤は保持している。

## 商品登録とCSV出力の修正

従来の確認では、実AWSの未認証リクエストは管理者判定で401になり、MiniStackは `test` モードで処理されていた。どちらも認証済みの `aws` モードで業務処理に入る経路を通らなかった。

- [x] 修正前にAWSモードのLambdaへ署名済みのテスト用管理者トークンを渡し、商品登録と売上0件のCSV出力で503を再現した。商品・売上サービスが `local` と `test` に限定され、DynamoDBクライアントの作成前に拒否していた。集計、CSV出力・取込も売上サービスに依存する。
- [x] [管理者判定](../apps/api/src/sales_manager_api/auth.py)に実行環境の確認を集約。Lambdaの設定確認・署名鍵の取得を維持した。環境変数だけでAWSを有効にできず、初期化・リセットCLIはローカル専用のまま。
- [x] [Lambdaの回帰試験](../apps/api/tests/test_lambda_handler.py)で商品登録201と3件のトランザクション、CSV出力201と見出しのみの取得200、未認証401と別店舗403を確認。DynamoDB・S3は模擬した。MiniStackで関数間の8項目を再実行し、一時資源を片付けた。APIイメージ `sales-manager-api:day23-fix` を別に作成し、ソースの一致と起動条件を確認した。
- [x] 検証担当者が現行の両関数と修正版のローカルイメージを照合し、ECRへの送信とダイジェストの一致を確認した。
- [x] 変更セットの `CREATE_COMPLETE / AVAILABLE`、非公開の維持、パラメーターと変更セットのテンプレートの一致を確認。検証担当者の照会で `ApiFunction.Code` の変更と `WebFunction`・`WebRole` のARN参照の再評価の計3件、全て置換なしと判明した。旧検査は1件を想定していた。
- [x] 3件の明細を模擬して旧検査の失敗を再現。修正版は配備中のテンプレートとの一致も検証し、順序が異なる場合も変更元・評価方法・対象項目を照合する。Web側への直接変更、意図しない参照、欠落・重複、置換候補を拒否する試験に成功した。
- [x] 検証担当者が変更セットを再照合。非公開の維持、`ApiDigest` のみ変更、ARN参照の一致、置換なし、一時ポリシー案の指摘0件を確認した。登録後にポリシー本文も一致した。
- [x] 変更セットを実行し、`UPDATE_COMPLETE / private` と修正版APIのダイジェストを確認。API・Webとも `Active / Successful`、イメージと実行ロールが一致し、関数URLはない。`cleanup-api` で一時ポリシーが登録中であることを確認した。
- [x] 検証担当者が[手順6](DAY23_API_UPDATE.md)で配備と一時ポリシーの一致を再確認し、`sales-manager-cfn-dev` から `SalesManagerApiUpdate` を解除した。登録名の照会結果は `false`。この時点ではWebは非公開。
- [x] 2026-12-21に検証担当者が再検証のための約60分の公開を了承し、手動で非公開に戻すことを確認した。
- [x] 検証担当者が修正版APIの配備後に再公開用の変更セットを作成し、`day23_review_web` で `private` から `public` への追加5件・変更1件・置換なしと公開用ポリシーの一致を確認した。
- [x] 同じ変更セットを再照合して実行し、検証担当者が `UPDATE_COMPLETE`、`Phase` が `public`、出力キーに `WebOrigin` があることを確認した。
- [x] 検証担当者が再公開後の実AWSでログイン、商品一覧の表示、商品登録、売上登録、売上集計、CSV出力の6項目すべてに成功した。
- [x] ローカルでは[取込テンプレート](../apps/web/public/sales-import-template.csv)をメモリー上の保存層で検証。商品2種類と、全明細を同じ有効な商品コードに置き換えた場合の両方で、初回2売上・3明細・数量4・1,980円、登録後の再検証で新規0売上・登録済み2売上・新規分0円を確認した。
- [x] 検証担当者が実AWSで売上CSVの取り込み完了を確認。実際の件数・金額、同じファイルを再検証したときの重複判定は未報告。
- [ ] HTTPS・Origin・Cookieの詳細、訂正・取消、空期間と売上ありのCSVの内容は個別の確認結果を記録する。

## 再検証後の公開停止（2026-12-21）

[手順6の停止後の照会](DAY23_AWS.md)に `day23_check_after_stop` を追加した。上表の72件には、停止後の構成と有効人数の確認、リソースの残存・欠落・異常、プール不一致、応答の欠落、出力の匿名化を模擬した8件を含む。AWS CLIを模擬してBashとzshで正常、構成不一致、別アカウントの各3件も確認した。

- [x] 検証担当者が停止用変更セットの `CREATE_COMPLETE / AVAILABLE` と `Phase=private` を確認。削除は `AllowWebInvoke`、`FrontDoor`、`WebIntegration`、`WebRoute`、`WebStage` の5件。変更は `WebFunction` の1件で置換なし。両イメージは配備済みのダイジェストを引き継いだ。
- [x] 同じ変更セットを実行し、`UPDATE_COMPLETE`、`Phase=private` を確認。出力は `UserPoolId`、`ApiRepository`、`WebRepository` の3件で、`WebOrigin` はない。スタックと保存データはDay 25まで維持する方針。
- [ ] 旧ログインURLへの外部からの接続結果を確認する。
- [x] 検証担当者が停止更新後に `day23_check_after_stop` を実行した。APIとWebはともに `Active / Successful` で、イメージと実行ロールが一致し、関数URLはどちらもない。スタック内のリソースは `private` の16件と一致し、公開用リソースは0件。
- [x] 同じ照会で、検証用Cognitoプールのユーザーは1人中1人が有効。専用ロールには公開・停止用の `SalesManagerWeb` が登録され、API更新専用の `SalesManagerApiUpdate` は登録されていなかった。これは停止直後の記録で、ユーザーやIAMの設定変更は含まない。
- [x] 2026-12-21に検証担当者がDay 25完了までの維持方針を決定した。Webは非公開、Cognitoの検証ユーザーは有効のまま、専用ロールの `SalesManagerWeb` は登録したままとする。解除済みの `SalesManagerApiUpdate` は追加しない。Day 25完了時に扱いを再確認する。
- [ ] 実際の利用料金を確認する。

実AWSの操作は検証担当者が行う。Qiita投稿は未実施。Day 24の開始指示を受けた。

## 承認・マージ記録

2026-12-21にドキュメントのレビュー完了を確認。[PR #22](https://github.com/hirolisberger/sales-manager-dashboard/pull/22)の提出先端 `b327258` とマージコミット `eb665ba` のツリーは一致。[PRのCI](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/50737027448)と[mainのCI](https://github.com/hirolisberger/sales-manager-dashboard/actions/runs/50737046249)は成功。注釈付き[day23タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day23)の参照先が同じマージコミットで、`feature/day23` も保持されていることを確認した。
