# AWS実環境へ進む前の準備

2026-12-18更新。Day 22と[Day 23のローカル検証](DAY23_COMMANDS.md)にAWSログインは不要。以下のアカウント準備とログイン例は、許可された実AWSで作業を始める前に使う。

## 認証情報が必要になる時期

| Day | 作業 | 実AWSの認証情報 |
| --- | --- | --- |
| 20 | MiniStackへの結合・画面E2Eテスト | 不要。ローカル用のダミー資格情報をSDKへ明示する |
| 21 | CIのlint・型・テスト・ビルド | ローカル環境を使う確認には不要。AWSへの自動配備は別途設計する |
| 22 | IaC・配信構成・権限・費用・撤去方法の確定 | 不要。cfn-lint、テンプレート内の比較、MiniStackで検査 |
| 23 | 許可したAWS環境へのデプロイ・動作確認 | 必要。実アカウント参照・変更セット作成の前にログインと権限を確認 |

Day 23では、検証担当者が手元でログインと接続先の照合を完了した。確認範囲と残りの作業は[検証記録](DAY23_REVIEW.md)を参照する。

## 今、コンソールで準備できること

1. 開発・検証に使用できるAWSアカウントを用意する。既存の業務アカウントなら管理者が認める環境を使う。対象アカウントを取り違えないよう、用途を控える。
2. ルートユーザーへMFAを設定し、普段の操作は別のIAMユーザーまたはフェデレーションしたロールで行う。ルートユーザーのアクセスキーは作成しない。[AWSのルートユーザー管理](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html)
3. 料金の確認方法を決める。AWS Budgetsを利用する場合は、許容する月額、通知先としきい値を設定する。通知は予算超過時の自動停止や支払額の上限を保証しない。集計・通知には遅延がある。[AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)、[通知の注意点](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-best-practices.html)
4. 検証用スタックのリージョンは東京 `ap-northeast-1` とした。アカウント側で利用可能なことを確認する。
5. パスワードや復旧コードはパスワード管理ツールなどで保管する。GitHubのPAT、LocalStackのAuth Token、AWSの認証情報、アプリのCognitoログインは別のものとして管理する。

[構成、権限の範囲、月額の試算、撤去手順](AWS_INFRASTRUCTURE.md)を確認する。現時点でLambda・S3・DynamoDB・Cognitoなどを手作業で作成する必要はない。無料枠だけで必ず運用できるとは扱わない。

## CLIのログイン方法を選ぶ

長期アクセスキーをアプリの`.env`へ入れる方法を前提にしない。一時的な認証情報を優先する。[AWSの一時認証情報](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp.html)

### 既にIAM Identity CenterのAWSアカウントアクセスを使える場合

管理者から案内されたSSO開始URL・リージョン・対象アカウント・ロールを使う。SSO設定後の認証確認例は次のとおり。**今すぐ実行する必須コマンドではなく、該当環境が用意できてから手元で実行する。**

```bash
aws configure sso --profile sales-manager-dev
aws sso login --profile sales-manager-dev
aws sts get-caller-identity --profile sales-manager-dev
```

各行は別コマンド。設定ウィザードではSSOの案内に従い、アプリを配置するリージョンには`ap-northeast-1`を指定する。最後のコマンドは接続先のAccount・Arnを表示する読み取り確認で、アプリを作成しない。[AWS CLIのSSO設定](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)

Identity Centerには組織インスタンスとアカウントインスタンスがある。**単独アカウントのアカウントインスタンスを有効にするだけでは、AWSアカウントへSSOでアクセスする機能は使えない。** このために新しくOrganizationsを作る作業を、現時点の必須準備にはしない。[インスタンスの機能比較](https://docs.aws.amazon.com/singlesignon/latest/userguide/identity-center-instances.html)

### 単独アカウントでコンソールのIAMユーザー・ロールを使う場合

AWS CLI v2.32.0以降では、ブラウザーでサインインして一時認証情報を得る`aws login`がある。**ルートユーザーでの開発操作には使わない。** IAMユーザーまたはロールのMFAと、`SignInLocalDevelopmentAccess`によるログイン許可が必要。アプリを作成する権限は別途必要になる。[AWS CLIのブラウザーログイン](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

```bash
aws --version
aws login --profile sales-manager-dev
aws sts get-caller-identity --profile sales-manager-dev
```

こちらも各行は別コマンド。`aws login` はブラウザーでの認証待ちになる。リージョンには `ap-northeast-1` を指定する。`SignInLocalDevelopmentAccess` はログイン用の権限で、CloudFormation・ECRなどの操作権限は別途確認する。

今回の手元の環境ではAWS CLI v2.32.3の導入をバージョン表示で確認した。Day 22の動作確認ではCLIを使わない。導入する際は[公式のインストール手順](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)に従う。プロファイル名 `sales-manager-dev` は例。既存のプロファイルで接続先を確認できた場合は、その名前を[Day 23の手順](DAY23_AWS.md)でも使う。

## 認証情報と対象の扱い

- AWS CLIの設定・認証キャッシュはユーザーの`.aws`配下などで管理される。リポジトリや記事へコピーしない。SSO URL・Account・Arnも公開用の例では仮表記にする。
- `get-caller-identity`の結果は自分の画面で確認する。認証情報、認証用URL、コード、出力全文をチャットへ貼る必要はない。
- 設定後に伝える情報は「ログイン確認済み」「使用リージョン」「SSOかブラウザーログインか」「予算の希望」で足りる。配備前には対象アカウントと作成差分を手元で照合する。
- MiniStackのローカルSDKは実資格情報・profile・別エンドポイントから分離されている。AWSログインをしても、Day 20のテストをAWSへ切り替えない。
- Day 23でLambda向けの接続処理と共有セッションを追加した。[実AWSの検証](DAY23_REVIEW.md)でログインとログアウトを確認した。[修正版APIの反映](DAY23_API_UPDATE.md)と一時権限の解除は非公開のまま完了した。アカウントの準備とリソース作成は別に進める。
- AWSへの適用は、構成、権限、見積もり、削除方法を提示してから行う。GitHubやQiitaのレビュー承認だけではAWSへの作成許可として扱わない。
