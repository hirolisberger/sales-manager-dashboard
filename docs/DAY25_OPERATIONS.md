# Day 25　検証環境を維持するか、撤去するか

## 今回の作業範囲

最終レビューは[ローカル確認](DAY25_COMMANDS.md)で完結します。**Day 25完了までは実AWSのWebを非公開で維持し、検証ユーザーとIAM権限もそのまま残します。** 完了時に自動で無効化・削除する処理はありません。実AWSの照会・変更は利用者本人がターミナルCで行い、再公開、配備、権限変更、データ削除は対象と影響をそれぞれ確認して決めます。

[Day 23で公開を停止したときの記録](DAY23_REVIEW.md)と[配備テンプレート](../infra/aws/template.yaml)を基準にします。Day 25では実AWSに接続しておらず、以下は当時の照会結果です。

| 確認対象 | 停止後の記録 |
| --- | --- |
| 東京の検証スタック `sales-manager-dev` | `UPDATE_COMPLETE`、`private`、構成16件 |
| 公開経路 | スタック内の公開用リソース0件、`WebOrigin` なし、両Lambdaの関数URLなし |
| 認証 | Cognitoの検証ユーザー1人が有効 |
| CloudFormation用ロール | `SalesManagerWeb` 登録あり、更新用の一時ポリシー `SalesManagerApiUpdate` 登録なし |
| 監視 | Day 24のAPI変更と監視用スタックは未配備 |

## 完了後の判断

1. **維持する場合**は、次に使う日、検証ユーザーが必要な期間、公開用権限を残す理由、費用の確認日を決めます。非公開の間も、データ・バックアップ、ECRイメージ、シークレット、ログなどの保管に費用が発生し得ます。請求画面でサービス別の実績を確認します。今回、実額の照会は行っていません。
2. **一時休止する場合**は、基盤とデータを残す範囲を決め、許可を得た項目だけ検証ユーザーの無効化や公開用ポリシーの解除を行います。アプリのセッション、Cognitoのトークン、IAMの権限は別々に確認します。署名と有効期限をローカルで検証する仕組みでは失効済みトークンが通る場合があるため、[Cognitoの失効時の注意点](https://docs.aws.amazon.com/cognito/latest/developerguide/token-revocation.html)も確認します。
3. **撤去する場合**は、次の順序で担当者と対象を決めます。売上を残す場合、スタックを削除した後にも管理者と保管期限が必要です。

## 撤去を選んだ場合の確認表

[Day 23の手順1と手順6](DAY23_AWS.md)で接続先と停止状態を確認した後、[インフラの撤去手順](AWS_INFRASTRUCTURE.md)と併用します。`day23_check_after_stop` は非公開の16件を照合するため、撤去**前**に使います。状態、対象アカウント、リージョン、スタック、想定件数が違えば操作を止めます。以下のチェックは未実施です。

- [ ] **入口と書き込みを止める。** 公開中なら先に公開停止だけを行い、非公開状態を照合します。直接呼び出しや進行中の取り込みも確認します。最後の売上、訂正履歴、CSV、必要なログを確認し、物理IDとイメージのダイジェストは非公開の台帳に控えます。
- [ ] **復元できるか確認する。** 必要なバックアップを選び、[復旧手順](DAY24_OPERATIONS.md)に従って別の表で件数・金額・履歴と復元時点以降の変更を確認します。[DynamoDBのPITR](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Point-in-time-recovery.html)とオンデマンドバックアップの保持・削除判断を分けます。CSVだけでは取消済みの取引や履歴を復元できません。
- [ ] **アプリを外す。** 7日間保持する設定のログも、ロググループの削除前に必要分を退避します。`private` から `foundation` への変更セットで、API・Webの関数、実行ロール、ロググループの計6件の削除を確認します。業務データの削除や置換が混ざる場合は進めません。公開・停止専用の手順を流用せず、差分の承認後に反映し、基盤10件を確認します。
- [ ] **イメージを整理する。** [ECRの削除条件](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ecr-repository.html)は両方とも `EmptyOnDelete: false`。再配備に必要なイメージを別途保持するか決め、許可された専用リポジトリ2件だけを空にします。
- [ ] **基盤を削除する。** セッション表と署名鍵は失われます。Secrets ManagerのシークレットはCloudFormationの既定で復旧期間なしに削除される点に注意します。残すS3バケットのポリシー、Cognitoのクライアントと管理者グループも別資源として削除されるため、残存データのアクセス管理を先に決めます。削除承認後、スタックの終了状態とイベントを確認します。`DELETE_FAILED` なら[失敗理由を調べ](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/troubleshooting.html)、強制削除へ進みません。
- [ ] **残った資源を確認する。** 売上表、CSVバケット、ユーザープールには[削除ポリシー](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html) `RetainExceptOnCreate` があり、通常のスタック削除後も残ります。保護設定、バックアップ、オブジェクト、ユーザーを個別に確認します。不要なものの削除は別途承認を得ます。
- [ ] **権限と費用を確認する。** スタック外の[CloudFormationサービスロール](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)は削除処理が終わるまで維持します。他の用途がないことを確認してから、権限とロールの扱いを決めます。別途配備した監視設定があればその資源も確認し、保管中のデータと請求の再確認日を記録します。

AWSの参照資料とリポジトリの設定を2026年12月21日に照合しました。実環境での復元時間、完全撤去、撤去後の請求は未検証です。
