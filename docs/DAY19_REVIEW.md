# Day 19：Cognito認証・アクセス制御の検証とレビュー

2026-12-13検証。開発は実装完了、レビュー待ち。公開予定は2026-12-19 JSTで、Qiita操作は行っていない。

基点はDay 18の[PR #17](https://github.com/hirolisberger/sales-manager-dashboard/pull/17)マージ47f760aebe079d1589b5e64e06401dab699bad88。提出f0aa247とのツリー一致、マージ日時2026-12-13T14:43:46+09:00をGitHub公開APIで確認し、mainをff-only同期した。同マージに注釈付き[day18タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day18)を作成・pushし、feature/day18を保持。feature/day19で作業し、独立したdocs/publication-20261130は含めない。

## レビュー対象

1. [Qiita記事](../qiita/day19-cognito-authentication-and-access-control.md)：認証・権限・セッションと制限の説明。
2. [操作とコマンド](DAY19_COMMANDS.md)：準備、A/B/C、ログイン、拒否、ログアウト、dev/start。
3. [認証仕様](AUTHENTICATION.md)：JWT検証、管理者グループ、操作者、セッション、AWS移行の残課題。
4. [API仕様書](contracts/openapi.yaml)：20操作。health/login以外の業務APIとauth/meを認証必須に更新。

Pythonはauth.py・auth_routes.py・auth_setup.py、設定・SDK・API各依存と操作者の受け渡しを追加。Webは/login、ログイン/ログアウトRoute Handlerとフォーム、サーバーのセッション保存、各ページ・読込・書込ルートの認証を追加した。既存の業務ルール・入力検証・Origin検証は維持する。APIへPyJWT 2.15.1とcryptography 50.0.2を追加し、ロックで固定。Next.js側の依存・ロック、Compose/infra、Day 0〜18記事本文は変更しない。Day 18確認記録には承認/PR/タグの完了情報だけを追記する。

## 実行結果

| 確認 | コマンドと結果 |
| --- | --- |
| Python全体 | uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q：617件成功、認証59件追加 |
| Python静的検証 | uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts：成功 |
| API仕様 | uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py：6グループ成功、20操作 |
| Node.js | npm --prefix apps/web test：524件成功、認証/セッション22件追加 |
| Web静的・型・ビルド | npm --prefix apps/web run lint / typecheck / build：成功 |
| 実Cognito/API | python scripts/verify_day19_auth.py：8項目成功 |
| 実Cognito/本番Chrome/dev | python scripts/verify_day19_auth.py --browser：上の8項目＋ブラウザー20項目＋隔離dev1項目＝29項目成功 |
| 手動手順の確認 | 生成api.envを使う専用API・本番Next.jsでhealth 200、未認証401、ログイン、認証済みSSR、ログアウトを確認。DEBUGログにも生成パスワード/JWTなし |
| 準備CLI | sales-manager-authの初回で商品2件/売上0件/アカウント4件。再実行でprepared:false、既存データ保持 |
| 配布物 | sdist/wheelを作り、ハッシュ付き実行時依存だけの別仮想環境でソース外のwheelからJWT/crypto・準備CLI・20操作を読込確認 |

ここでのuvは.tools/uv/bin/uv。実SDK・Chromeのログ/画像は.cache/day19-authと.cache/day19-liveへ保存し、公開しない。API試験を先に実行し、ブラウザー試験では別の一時資源で同じAPI試験も行っている。単純に件数を足して独立ケース数としては扱わない。

### 認証・セッション単体試験

認証の59件はtest_auth.pyで実際のRSA署名を使う。トークンなし/重複ヘッダー/形式、alg・kid・未対応ヘッダー、改ざん、必須claim、期限切れ、未来iat/nbf、iss/client_id/token_use、subの型、管理者/店舗、JWKSの欠損・破損・弱い鍵・更新・障害を確認した。

healthの無依存、awsモードでのSDK生成前拒否、全業務ルート群の未認証拒否、ログインのパスワード不一致・非対応Challenge・回数上限・JSON形式/サイズ、ログへの資格情報非出力、認証したsubの売上/取り込み履歴への反映も含む。

既存の業務単体fixtureだけはCognitoAuth.principalをモックしてlocal-adminで実行する。認証試験と実接続試験はそのモックを使わない。設定による実行時の認証無効化フラグはない。Node.jsでは、セッションIDの乱数・コピー・件数上限・最大15分・失効/削除、ログイン入出力、接続先・期限・no-store・安全なエラーを確認した。

### 実Cognito/APIの8項目

- 全業務ルート群のトークンなし401と、保存処理へ進まないこと。
- 誤パスワード401、グループなし/別店舗403。
- MiniStackが発行したRS256アクセストークンと、別の管理者のsub。
- 改ざん、IDトークン、同じプールの別クライアント用アクセストークンの拒否。
- 同じ店舗の売上共有、履歴の操作者、ユーザーごとの要求キー。
- CSV取り込みの操作者と店舗全体での外部ID重複防止。
- 集計とCSV金額、S3保存/ダウンロード、別管理者による他者出力の404。
- actor_id/store_idのクライアント指定拒否。

実Cognitoの15分期限を待つ試験は行わず、署名済み期限切れJWTの拒否とサーバーセッション期限は単体試験で確認した。ブラウザーのCookie消失時の誘導も確認したが、即時JWT失効や実AWS検証の代替とはしない。

### ブラウザー20項目と隔離dev

専用本番Next.js・Chromeプロファイルを使い、未認証のページ誘導/書込拒否、誤パスワード、非管理者/別店舗、HttpOnly/Strict・不透明Cookie、Web Storageへトークンなしを確認。再ログイン時の旧Cookie失効と、ブラウザー向け応答がok:trueだけであることも確認した。

認証後の商品登録/更新、売上登録/詳細/訂正/取消、ダッシュボード、CSV取込/出力/取得、Origin違反・改ざんCookie・ログイン/ログアウトCSRF拒否、ログアウト後の旧Cookie拒否、同店舗の別管理者の共通画面、Cookie消失、390px、ブラウザーからPython/Cognitoへの直接通信なし・JS例外なしを確認した。

隔離devコピーでもログイン→サーバー描画→ログアウトを確認した。既存の.next/dev・個人.envを使わず、一時コピーを削除した。1365/390px画像を目視確認し、ログイン画像には入力前のフォームだけを使用する。

## レビューで確認してほしいこと

- demo-adminでログインでき、商品・売上・CSVを操作できるか。
- demo-admin-2で同じ店舗のデータが見えるか。
- demo-viewerとdemo-other-storeが拒否され、誤パスワードが成功扱いにならないか。
- ログアウト後に業務ページへ直接アクセスするとログインへ戻るか。
- A/B/Cと生成したローカル用資格情報の手順が分かるか。
- 記事のJWT・Cookie・期限・制限と、実際の動作が一致するか。

## 残課題と停止条件

実AWS/IAM・HTTPS・MFA/PKCE・Hosted UI、即時JWT失効、分散レート制限、複数Node.js間の共有セッション、負荷/費用、他ブラウザーは未検証。MiniStackの管理API/IAMを本番の権限保証と同一視しない。ログアウトはWebセッションを直ちに無効にするが、発行済みBearerの即時失効は保証しない。グループ変更も既存JWTに即時反映しない。

現在のメモリーセッション/HTTP Cookie設定はローカル用。Day 22〜23で共有保存先・Secure Cookie・本番Cognito/JWKS/IAMを検証してから公開配備する。Mermaidは処理との対応を確認したが、レンダラー表示は未確認。

今回起動した専用API/Next.js/Chrome・一時テーブル/バケット/プール・devコピーとテスト用資格情報ファイルを削除。既存MiniStack、Day 15〜18確認用データ、Day 19レビュー用資源は保持する。今回の検証に残る失敗はない。Day 19はレビュー待ちで、承認前にmainマージ・day19タグ・Day 20・Qiita操作へ進まない。

## 公開候補とレビュー提出

公開候補273ファイルをGitleaks 8.30.1の標準ルール、除外コメント無効・redact=100で検査し検出0件。実LocalStackトークンと今回生成した4パスワードの実値照合、個人パス/メール・秘密鍵のパターンを確認した。個人.env/認証ファイルと私用運用資料は台帳を除き開始時のハッシュ・権限を保持。新しい資格情報もGit対象外でファイル600・ディレクトリ700を確認した。

全WebソースのGit対象、Next.js依存/ロック・Compose/infra・Day 0〜18記事本文の不変を確認。文書84本・相対475リンク・シェル292ブロック、YAML/JSON構文・git diff --checkが成功。検査は今回の公開候補で、履歴を書き換えない。検査用コピーは削除した。

実装・記事・検証のレビュー対象は620f26d2a5182ff40b41fcf06a3517da3f33323f。このハッシュの記録だけを別コミットにする。Gitアーカイブ273ファイルに全Webルート・API認証を含み、私用資料・認証ファイル・生成したパスワードを含まないことを確認した。feature/day19をGitHubへpushし、既定どおりユーザーのブラウザーでmain向けPRを作成する。PRは未作成で、.cache/day19-pr-title.txt、day19-pr-body.md、day19-pr-url.txtへタイトル・本文・作成リンクを用意する。承認前にmainマージ・day19タグ・Day 20・Qiita操作へ進まない。

## 2026-12-13：ログイン画面を独立した表示へ修正

ユーザーの動作確認OKと、ログイン画面には左メニューが不要という修正指示を受けた。全体のレビュー承認とは扱わず、feature/day19で対応した。

未ログイン時はサイドバー・業務用ヘッダーを描画せず、ログインフォームだけを中央に表示する。ログイン後の業務用UIをworkspace-shell.tsxへ分け、クライアント側の遷移でログイン画面へ戻った場合もメニューを残さない。ログイン済みで/loginを開く場合はホームへ誘導する。表示変更と独立したページ/APIの認証は維持する。記事・仕様・手順も更新した。

追加した確認は、未ログイン時の業務用UIのDOM不在と、ログイン済みでの/loginからの誘導。既存のログアウトとCookie消失の確認も、メニュー不在とクライアント遷移まで確認するよう補強した。モバイルのログインフォーム、隔離devでのログイン前後のサイドバーも確認する。修正後はNode524件、Biome・型・本番build、実Cognito/API8項目・Chrome20項目・隔離dev1項目の29項目が成功した。APIソースは変更していないためPython全体の再実行は行わず、修正した画面と認証後の業務操作を実接続で確認した。1365/390pxの画像を目視確認し、メニュー不在・中央配置・横にはみ出さないことを確認した。公開候補274ファイルのGitleaks検出0と、生成パスワードの実値照合・Git除外・文書84本/相対475リンク/シェル292ブロックを確認。修正後のレビュー対象はc4f7e49e5d803c486926a0eea4020ecfb6930637。このハッシュの記録だけを別コミットにする。従来の対象620f26dからの変更は、ログイン画面の構成・対応するブラウザー検証・記事/資料に限る。

## 2026-12-13：レビュー承認・PRマージ・タグ

ユーザーがDay 19のプルリク完了・ドキュメントレビュー完了を明示し、Day 20開始を指示した。[PR #18](https://github.com/hirolisberger/sales-manager-dashboard/pull/18)は2026-12-13T15:59:34+09:00にマージ済み。マージコミット5ab9ecfc99e72a7a3aaecd3ff1b25da4f10e25f4は提出済みfeature/day19の8082415とツリーが一致し、承認対象はログイン表示修正を含むc4f7e49e5d803c486926a0eea4020ecfb6930637。ローカルmainをff-only同期し、同マージへの注釈付き[day19タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day19)を作成・pushした。feature/day19を保持。ここでは承認・マージ・タグの記録だけを補完し、Day 19の実装と記事本文は変更していない。Qiita操作は未実施。
