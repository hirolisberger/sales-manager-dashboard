# Day 19：ログイン・API認証の確認とコマンド解説

2026-12-13確認。すべてsales-manager-dashboard/で実行する。[仕様](AUTHENTICATION.md)、[結果](DAY19_REVIEW.md)、[記事](../qiita/day19-cognito-authentication-and-access-control.md)を参照。

| ターミナル | 役割 |
| --- | --- |
| A | Python API。手動確認中は起動したまま |
| B | Next.jsのdevまたはstart。画面確認中は起動したまま |
| C | MiniStack、準備CLI、テスト、ビルド |

MiniStackはバックグラウンドで動く。Cを開き続ける必要はないが、手動の画面確認にはMiniStack・A・Bすべてが必要。前DayのA/BはCtrl+Cで停止して設定を切り替える。Day 19からは業務APIが認証必須となるため、前Dayの無認証curlをそのまま使うと401が正常。過去Dayの手順を再現する場合はそのDayのタグを使う。

## 1. ブランチ・環境（各ターミナル）

```sh
git switch feature/day19
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

git switchは今回のソースへ切り替える。レビュー前なのでday19タグは未作成。PATH/UV_CACHE_DIRは現在のシェルでだけツールとキャッシュの保存先を変える。

## 2. ロックから導入（C）

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
```

APIへPyJWT 2.15.1・cryptography 50.0.2を追加した。contractsはAPI仕様検証用グループで、同期・実行の両方に指定する。uv runが仮想環境を選ぶため、activateは不要。システムのPythonへpip installしない。

## 3. MiniStackとレビュー用アカウントを準備（C）

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked sales-manager-auth
```

初回はprepared:true、商品2件・売上0件・アカウント4件。再実行時はprepared:falseとして既存データを保持する。Day 15〜18のデータは変更しない。レビュー用資源はsales-manager-test-day19-reviewのテーブル/バケットと専用Cognitoプールで、実AWSは操作しない。

.cache/day19-review/credentials.jsonをVSCodeで開き、ユーザー名に対応するパスワードを手元で確認する。このファイルはGit対象外で権限600。パスワードを記事・PR・会話やスクリーンショットへ転載しない。

| ユーザー | 確認用途 |
| --- | --- |
| demo-admin | 店舗demoの管理者。通常の画面操作 |
| demo-admin-2 | 同じ店舗の別管理者。同じ商品・売上を参照 |
| demo-viewer | 管理者グループなし。ログイン403を確認 |
| demo-other-store | 別店舗の管理者。店舗demoでは403 |

資格情報は自動生成したローカル専用の値で、GitHub/実AWS/LocalStackのパスワードやトークンを入力する必要はない。

## 4. Python APIを起動（A・維持）

```sh
.tools/uv/bin/uv run --project apps/api --locked sales-manager-api \
  --env-file .cache/day19-review/api.env --port 8000
```

準備CLIが作ったCognitoのプール/クライアントと専用テーブルを使う。OS環境変数を以前exportしている場合はそちらが優先されるため、DYNAMODB_TABLE・STORE_IDなどが前Dayの設定に残っていないことを確認する。私用.envを上書きしない。

## 5. Next.jsを起動（B・維持）

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

http://127.0.0.1:3000/login を開く。API_BASE_URLはNext.jsサーバーだけが使う設定。NEXT_PUBLIC_へトークンを設定しない。

## 6. ブラウザーで確認

1. 未ログインで/dashboardや/importsを開き、ログイン画面へ移ることを確認する。左メニューと業務用ヘッダーは表示されず、中央にフォームだけが表示される。
2. demo-adminと手順3のパスワードでログインする。ホームの商品、左メニュー、ログアウトボタンが表示される。
3. 商品を登録し、売上登録→検索・詳細→訂正/取消→集計を確認する。CSV取り込み・出力もログイン後に操作する。
4. ログアウト後、メニューが消えることを確認する。業務ページへ直接アクセスしても、メニューのないログイン画面へ戻る。
5. demo-admin-2でログインし、同じ商品・売上が見えることを確認する。
6. demo-viewerとdemo-other-storeはログインできず、店舗管理者の権限がない旨が表示される。
7. 誤ったパスワードでは定型のエラーになり、成功画面へ移らない。
8. ログイン済みで/loginを開くと、ホームへ戻る。

ブラウザー開発者ツールのApplicationで、sales_session CookieがHttpOnly・SameSite=Strictであることも確認できる。Cookieは不透明なIDで、JWTではない。localStorage/sessionStorageへトークンは保存しない。HTTPのローカル環境なのでSecureはfalse。Next.js再起動でセッションが消えるため、その場合は再ログインする。

## 7. ターミナルから未認証の拒否を確認（C）

```sh
curl -i http://127.0.0.1:8000/health
curl -i http://127.0.0.1:8000/products
```

healthは200、productsは401とWWW-Authenticate: Bearerが期待値。401はAPI停止のエラーではない。ブラウザーでログインしていても、curlはブラウザーのセッションを自動では引き継がない。

## 8. 単体テスト・API仕様・静的検証（C）

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project apps/api --locked ruff check --config apps/api/pyproject.toml apps/api scripts
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run typecheck
```

Pythonの認証テストは実際のRSA署名を使い、期限切れ・発行元・client_id・改ざん・権限・JWKS障害を確認する。既存の業務単体テストだけはidentityをモックする。実行時に認証を無効化する設定は追加していない。API仕様は20操作。これらはMiniStack・A/Bなしで実行できる。

## 9. 実Cognitoとブラウザーを自動確認（C）

**BのdevだけをCtrl+Cで止めてから**実行する。専用APIを起動するためAは使わず、MiniStackは必要。

```sh
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day19_auth.py
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day19_auth.py --browser
```

各行は別コマンド。行末へバックスラッシュを追加しない。1本目のPythonは実Cognito・DynamoDB・S3を通すAPI試験。--browserはそれに本番Next.js/Chromeの画面操作と隔離したdev試験を加える。Chromeが既定の場所にない場合はDAY19_CHROME_PATHを指定する。Node/uvは手順1のPATHを使う。

一時プール・テーブル・バケット・サーバー・Chromeプロファイル・テスト資格情報を片付け、レビュー用資源は保持する。結果は.cache/day19-auth/result.jsonと.cache/day19-live/result.json。画像とログも.cache内で、パスワード・JWT・Cookieを出力しない。verify_day19_web.mjsは専用APIと一時資格情報を必要とする内部ヘルパーなので、通常は上の--browserから実行する。

## 10. 本番モードを手元で確認（B）

Bのdevは停止し、手順9のbuildが成功した状態で実行する。**AとMiniStackは起動したまま**にする。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run start -- --port 3000
```

ログインし直し、手順6と同じ操作を確認する。dev/startはNext.jsの実行方式の違いで、API・テーブル・Cognitoが同じなら業務データは共有する。セッションはNext.jsのプロセス内なので、切り替え時にログインし直す。

## 11. 終了

A/Bは各ターミナルでCtrl+C。MiniStackも停止する場合のみCで実行する。

```sh
docker compose --env-file /dev/null -f compose.yaml down
```

通常downは名前付きボリュームを保持する。down -vやボリューム削除は商品・売上・Cognito情報を消すため、この手順には含めない。APIだけ再起動した場合はNext.jsのセッションが残り、JWTが有効で接続先が同じなら操作できる。
