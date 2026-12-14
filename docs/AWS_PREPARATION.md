# AWS実環境へ進む前の準備

確認日: 2026-12-14。Day番号は作業単位で、実施する暦日とは別。

## 認証情報が必要になる時期

| Day | 作業 | 実AWSの認証情報 |
| --- | --- | --- |
| 20 | MiniStackへの結合・画面E2Eテスト | 不要。ローカル用のダミー資格情報をSDKへ明示する |
| 21 | CIのlint・型・テスト・ビルド | ローカル環境を使う確認には不要。AWSへの自動配備は別途設計する |
| 22 | IaC・配信構成・権限・費用・撤去方法の確定 | 文書・構文確認だけなら不要。実アカウントの参照を伴うplanや初期化は必要 |
| 23 | 許可したAWS環境へのデプロイ・動作確認 | 必要。Day 22までにログイン・権限確認を終える |

今回は準備手順の説明まで。AWSアカウントや認証ファイルを読み取っておらず、AWSリソース作成・配備・IAM変更も実施していない。

## 今、コンソールで準備できること

1. 開発・検証に使用できるAWSアカウントを用意する。既存の業務アカウントなら管理者が認める環境を使う。対象アカウントを取り違えないよう、用途を控える。
2. ルートユーザーへMFAを設定し、普段の操作は別のIAMユーザーまたはフェデレーションしたロールで行う。ルートユーザーのアクセスキーは作成しない。[AWSのルートユーザー管理](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-best-practices.html)
3. 請求画面と通知先を確認し、AWS Budgetsで許容する月額と通知しきい値を設定する。通知は予算超過時の自動停止や支払額の上限を保証しない。集計・通知には遅延がある。[AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)、[通知の注意点](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-best-practices.html)
4. リージョンの候補を決める。このプロジェクトでは東京 `ap-northeast-1` を第一候補とし、Day 22で採用サービスの提供状況と配信構成を確認して確定する。
5. パスワードや復旧コードはパスワード管理ツールなどで保管する。GitHubのPAT、LocalStackのAuth Token、AWSの認証情報、アプリのCognitoログインは別のものとして管理する。

実際の月額見積もり、必要なサービス、配備用IAM権限はDay 22で提示する。現時点でLambda・S3・DynamoDB・Cognitoなどを手作業で作成する必要はない。無料枠だけで必ず運用できるとは扱わない。

## CLIのログイン方法を選ぶ

長期アクセスキーをアプリの`.env`へ入れる方法を前提にしない。一時的な認証情報を優先する。[AWSの一時認証情報](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_temp.html)

### 既にIAM Identity CenterのAWSアカウントアクセスを使える場合

管理者から案内されたSSO開始URL・リージョン・対象アカウント・ロールを使う。SSO設定後の認証確認例は次のとおり。**今すぐ実行する必須コマンドではなく、該当環境が用意できてから手元で実行する。**

```bash
aws configure sso --profile sales-manager-dev
aws sso login --profile sales-manager-dev
aws sts get-caller-identity --profile sales-manager-dev
```

各行は別コマンド。設定ウィザードではSSOの案内に従い、アプリを配置するリージョン候補には`ap-northeast-1`を指定する。最後のコマンドは接続先のAccount・Arnを表示する読み取り確認で、アプリを作成しない。[AWS CLIのSSO設定](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)

Identity Centerには組織インスタンスとアカウントインスタンスがある。**単独アカウントのアカウントインスタンスを有効にするだけでは、AWSアカウントへSSOでアクセスする機能は使えない。** このために新しくOrganizationsを作る作業を、現時点の必須準備にはしない。[インスタンスの機能比較](https://docs.aws.amazon.com/singlesignon/latest/userguide/identity-center-instances.html)

### 単独アカウントでコンソールのIAMユーザー・ロールを使う場合

AWS CLI v2.32.0以降では、ブラウザーでサインインして一時認証情報を得る`aws login`がある。**ルートユーザーでの開発操作には使わない。** IAMユーザーまたはロールのMFAと、`SignInLocalDevelopmentAccess`によるログイン許可が必要。アプリを作成する権限は別途必要になる。[AWS CLIのブラウザーログイン](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)

```bash
aws --version
aws login --profile sales-manager-dev
aws sts get-caller-identity --profile sales-manager-dev
```

こちらも各行は別コマンド。`aws login`はブラウザーでの認証待ちになる。初回のリージョン候補は`ap-northeast-1`。`SignInLocalDevelopmentAccess`はログイン用の権限で、Terraformなどの配備権限の代わりにはならない。Day 22で採用するIaCツールがこの認証方式を読めるかも確認し、必要なら公式の`credential_process`方式を検討する。

AWS CLIの導入はOS側への変更になるため、今のローカル開発を続けるための必須操作ではない。導入する際は[公式のインストール手順](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)に従う。この文書のCLI例は実AWSで未実行。

## 認証情報と対象の扱い

- AWS CLIの設定・認証キャッシュはユーザーの`.aws`配下などで管理される。リポジトリや記事へコピーしない。SSO URL・Account・Arnも公開用の例では仮表記にする。
- `get-caller-identity`の結果は自分の画面で確認する。認証情報、認証用URL、コード、出力全文をチャットへ貼る必要はない。
- 設定後に伝える情報は「ログイン確認済み」「使用リージョン」「SSOかブラウザーログインか」「予算の希望」で足りる。配備前には対象アカウントと作成差分を手元で照合する。
- MiniStackのローカルSDKは実資格情報・profile・別エンドポイントから分離されている。AWSログインをしても、Day 20のテストをAWSへ切り替えない。
- 現在のAPIはlocal/test専用で、awsモードは拒否する。Next.jsもメモリ内セッション・ローカルHTTP用Cookieである。AWS認証を準備しただけでは実環境へ配備できず、Day 22・23でHTTPS、セッション共有、接続境界などを整える。
- AWSへの適用は、構成、権限、見積もり、削除方法を提示してから行う。GitHubやQiitaのレビュー承認だけではAWSへの作成許可として扱わない。
