# Day 19：認証とアクセス制御

2026-12-13検証。[コマンド](DAY19_COMMANDS.md)、[結果](DAY19_REVIEW.md)、[API仕様書](contracts/openapi.yaml)を参照。現在はMiniStackによるlocal/test専用で、実AWSへは接続しない。

## 認証方式と権限

Cognito User PoolのUSER_PASSWORD_AUTHでログインし、Python APIがアクセストークンを検証する。アプリクライアントはシークレットなし、準備用クライアントのアクセストークン期限は15分。利用者は管理者のみで、同じ店舗の管理者は同じ商品・売上を操作する。

| 判定 | 条件・結果 |
| --- | --- |
| 認証 | RS256署名、固定した発行元、client_id、token_use=access、必須exp/iat/sub、nbfがあれば検証 |
| 期限・型 | exp/iatは整数、未来のiat・期限切れを拒否。発行から最大1時間。subは正規UUID |
| 管理者 | 署名済みcognito:groupsにsales-店舗ID-adminsが必要。現在はsales-demo-admins |
| 未認証・不正 | 401とWWW-Authenticate: Bearer |
| 正しいユーザーだが権限なし | 403。別店舗の管理者グループも拒否 |
| 設定・JWKS・サービス障害 | 503。認証を省略して続行しない |
| 非対応の追加認証 | CognitoのChallengeNameが返れば409。MFA/初回パスワード変更を成功として扱わない |

healthとauth/loginだけを公開し、auth/meと全業務ルートに共通の認証依存を付ける。保存層を生成する前に認証する。実行時の認証無効化フラグは設けない。既存の業務単体テストはテストfixture内だけでidentityをモックし、test_auth.pyと実接続試験は本物の認証ゲートを通す。

JWKSは設定済みのloopback endpoint/プールID/.well-known/jwks.jsonから取得する。トークンのiss/jkuを通信先に使わず、プロキシ・リダイレクトを禁止する。取得は最大64KiB、最大10鍵、RSA署名用2048bit以上。鍵は60秒キャッシュし、未知のkidは取得を制限して再確認する。algの混在、jku/jwk/crit等の未対応ヘッダー、鍵の重複を拒否する。設定がない状態でもhealthは200、業務は未認証401または設定不備503となる。

## Web側のセッション

1. ブラウザーが同一originのNext.jsへログイン情報を送る。
2. Next.jsがloopbackのAPIへ送り、APIがCognitoとJWT・権限を確認する。
3. Next.jsがアクセストークンをサーバーのメモリー内に保持する。
4. ブラウザーには32バイト乱数の不透明なセッションIDだけをCookieで渡す。
5. サーバー描画と全業務Route Handlerがセッションを確認し、API要求にBearerを付ける。

Cookie名はsales_session、HttpOnly・SameSite=Strict・Path=/、最大15分でJWTの期限も超えない。現在のHTTP loopback環境に限りSecure=false。localStorage/sessionStorageへトークンを置かず、ログインのブラウザー応答もok:trueだけにする。パスワードはログイン要求でだけ使用し、ファイルやセッションへ保存しない。準備CLIが生成する架空アカウント用パスワードは例外としてGit対象外の権限600のファイルへ保存する。

セッションは単一Node.jsプロセスのメモリー内、最大1,000件。期限切れを削除し、再ログインでは古いセッションを無効にする。ログアウトは同一originのPOSTのみで、サーバーの記録とCookieを削除する。古いCookieを再送しても業務Route Handlerは401にする。Next.jsの再起動や複数プロセス間ではセッションを共有しない。

各業務ページのサーバー処理と各データ読込関数で確認し、認証確認前にデータを返さない。未ログインなら/loginへ誘導する。Next.jsのストリーミング開始後はHTTP 200の中にリダイレクト情報が入ることがあるため、APIの401とページ誘導を分けて確認した。共通ナビゲーションは未ログインでも表示されるが業務データは取得しない。

CookieがあってもAPI側の署名検証を省略しない。APIから401/403が返れば再ログインへ誘導し、ブラウザー書込はサーバー側でも停止する。既存のloopback・Origin/Host・Sec-Fetch-Site検証を維持し、CSRF対策と認証を別々に適用する。

## 操作者・データ境界

売上登録・訂正・取消・CSV取り込みの履歴、要求キーの名前空間は、認証したsubを使う。クライアントがactor_idやstore_idを指定して権限を選ぶことはできない。店舗はAPI設定と署名済みの管理者グループを照合する。

同じ店舗の管理者は同じ商品・売上・履歴を参照する。要求キーは操作者ごとで、CSV取込元IDの重複防止は店舗全体で共有する。CSV出力情報・S3ダウンロードは引き続き作成者のみで、別管理者は404。Day 18以前のlocal-adminで作成した出力は、新アカウントから取得する対象にせず、新しく出力し直す。過去の売上そのものは削除しない。

## ローカル準備と記録

sales-manager-authは固定のDay 19用テーブル/バケットと、専用Cognitoプール・クライアント・4アカウントを作る。実AWS資格情報は使わず、Cognitoの通知はSUPPRESSとする。既存のmanifestがあれば接続を確認して保持し、パスワードや業務データをリセットしない。manifestなしの同名リソースや不完全な出力ディレクトリがあれば、上書きせず停止する。

.cache/day19-review/にapi.env・credentials.json・manifest.jsonを作り、ディレクトリ700・ファイル600とする。パスワード・JWT・Cookieを端末ログへ出力せず、アプリのログも固定メタデータだけを残す。SDKのDEBUGログは認証情報を含みうるため、CLI起動時にbotocore/boto3/urllib3をWARNING以上に固定する。ログインはプロセス全体で1分30回に制限する。分散レート制限ではない。

## 残る制約とAWSへの移行

オフラインJWT検証なので、ログアウト・グループ削除・ユーザー無効化が、発行済みBearerの即時失効を意味しない。Webセッションのログアウトは直ちに有効だが、取得済みJWTは有効期限まで使われうる。リフレッシュトークンは保存・使用せず、期限後は再ログインする。

実AWS、IAM、HTTPS、MFA/PKCE/Hosted UI、即時JWT失効、複数インスタンスのセッション共有、分散レート制限、負荷試験は未検証。Day 22〜23では共有セッション保存先・Secure Cookie・HTTPS・本番のCognito/JWKSとIAMを確定・検証してから公開配備する。現在のメモリーセッションとHTTP設定をそのまま公開運用へ使わない。認証設定がなくても無認証運用へ切り替えない。
