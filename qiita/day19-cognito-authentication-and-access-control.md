# 【Day 19】ログインとアクセス制御を実装する：Cognito・JWT・サーバー側セッション

シリーズ：**Next.js・Python・MiniStack・AWSで作る売上管理システム**

公開予定：2026年12月19日（日本時間）。開発・レビューとQiita公開は別に管理しています。

## はじめに

Day 18までに、商品・売上・集計・CSVを操作できるようになりました。今回は、店舗の管理者としてログインしたユーザーだけがこれらを操作できるようにします。

画面にログインフォームを置くだけでは、APIへ直接リクエストを送る操作を防げません。Python APIでもトークンを検証し、誰がどの店舗を操作できるかを判断します。画面からの操作には、Next.jsがサーバー側で持つセッションを使います。

## この記事の到達点

- MiniStackのCognitoへローカル専用のアカウントを用意する
- APIでアクセストークンの署名・期限・発行元・クライアント・管理者権限を検証する
- JWTをブラウザーのJavaScriptへ渡さず、ログイン・ログアウトを操作する
- 認証したユーザーを売上履歴と要求キーの管理に使う
- 未認証・権限不足・不正トークンをテストする

[リポジトリ](https://github.com/hirolisberger/sales-manager-dashboard)、[Day 18完成版](https://github.com/hirolisberger/sales-manager-dashboard/tree/day18)を参照してください。[day19タグ](https://github.com/hirolisberger/sales-manager-dashboard/tree/day19)はレビュー・PRマージ後に作成する予定で、現時点では未作成です。Qiita公開前にリンクを確認します。

確認環境はmacOS arm64、Next.js 16.4.6 / React 19.3.1、Node.js 24.22.2 / npm 11.19.1、Python 3.14.9 / uv 0.13.6、MiniStack 1.5.33です。APIへPyJWT 2.15.1とcryptography 50.0.2を追加し、ロックで固定しました。公式資料は2026年12月13日に確認し、Next.jsは採用版に同梱されたcookies・Route Handlerなどの資料も読みました。

## 1. Cognitoのグループで店舗の管理者を表す

利用者は管理者のみで、同じ店舗の別アカウントも同じ画面・業務データを使います。今回は、店舗demoの管理者をsales-demo-adminsグループの所属で表しました。

Cognitoのアクセストークンには、ユーザーが所属するグループをcognito:groupsとして含められます。APIは署名の検証後に、この値へ必要な管理者グループがあるかを確認します。[Cognitoのグループ公式資料](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-user-groups.html)

| 状態 | APIの判断 |
| --- | --- |
| トークンなし・改ざん・期限切れ | 401 |
| トークンは正しいが管理者グループなし | 403 |
| 別店舗の管理者グループだけを持つ | 403 |
| 対象店舗の管理者 | 業務処理へ進む |
| 設定不足・署名鍵取得の障害 | 503。認証を省略しない |

ユーザーが送ったactor_idやstore_idで権限を決めることはしません。店舗はAPI設定と署名済みのグループを照合し、操作者には検証済みのsubを使います。

## 2. JWTはデコードと検証を分ける

JWTの中身を読めたことと、その値を信用できることは別です。APIでは次の項目を検証します。[AWSのJWT検証資料](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-tokens-verifying-a-jwt.html)

- 署名アルゴリズムをRS256に固定する
- 設定したプールの発行元、client_id、token_use=accessを確認する
- exp・iat・subなどの必須情報、期限切れ・未来のiat・nbfを確認する
- その後に管理者グループを確認する

IDトークンを業務APIへ送っても受け付けません。アクセストークンのclient_idを確認し、IDトークンのaudを確認する処理と混同しないようにしました。[アクセストークンの公式資料](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html)

PyJWTには許可するアルゴリズムを明示します。トークン自身が指定したalgに合わせて検証方式を変えず、jkuやjwkなどの未対応ヘッダーも拒否します。[PyJWTのAPI資料](https://pyjwt.readthedocs.io/en/stable/api.html)

## 3. 署名鍵の取得先も固定する

MiniStackのJWTの発行元がAWS形式のURLでも、そのURLへ署名鍵を取得しに行きません。設定したloopback接続先とプールIDからJWKSのURLを組み立てます。

```text
http://127.0.0.1:4566/<LOCAL_POOL_ID>/.well-known/jwks.json
```

HTTPプロキシ・リダイレクトを使わず、トークンのissやjkuで通信先を選びません。鍵は60秒キャッシュし、未知のkidでの再取得も制限します。JWKSが壊れている場合や、必要な鍵を確認できない場合は失敗させます。

これは今回のローカル用の境界です。実AWSへの接続と本番用のJWKS取得は、後続Dayで設定・検証してから有効にします。

## 4. ブラウザーにはJWTを渡さない

Webでは、次の流れにしました。

```mermaid
sequenceDiagram
    participant B as ブラウザー
    participant W as Next.js
    participant A as Python API
    participant C as MiniStack Cognito
    B->>W: ユーザー名・パスワード
    W->>A: POST /auth/login
    A->>C: USER_PASSWORD_AUTH
    C-->>A: アクセストークン
    A->>A: 署名・期限・管理者権限を検証
    A-->>W: 検証済みトークンと期限
    W->>W: サーバー側セッションへ保存
    W-->>B: HttpOnly Cookieに不透明なIDだけを設定
    B->>W: 商品・売上の操作
    W->>A: サーバー側からBearerを付けて要求
    A->>A: 要求ごとにJWT・権限を再検証
    A-->>B: Next.js経由で処理結果
```

Cookieに入るのは32バイトの乱数から作るセッションIDです。JWTはNext.jsのサーバーのメモリー内に置き、localStorage/sessionStorageへ保存しません。ログイン時のブラウザー向け応答もok:trueだけにします。

CookieはHttpOnly・SameSite=Strict・Path=/、期限は最大15分でJWTの期限を超えません。今回のHTTP loopback環境ではSecure=falseです。Next.jsのCookieは非同期のcookies()で読み、Route Handlerで設定・削除します。[Next.jsのCookie資料](https://nextjs.org/docs/app/api-reference/functions/cookies)

業務ページのサーバー処理と各データ読込関数でセッションを確認し、未ログインなら/loginへ誘導します。ストリーミング開始後のリダイレクトはHTTP 200内に誘導情報が入る場合があるため、APIの401とページの移動を分けて確認しました。ログイン前は業務メニューやヘッダーを表示せず、中央のフォームだけを表示します。ログイン後に通常のメニューを表示し、ログイン済みで/loginを開いた場合はホームへ戻します。

Next.jsでは画面遷移でレイアウトが再利用されるため、業務用の表示をWorkspaceShellへ分け、ログイン画面へクライアント側で移動した場合にもメニューが残らないようにしました。この表示切り替えとは別に、各ページとAPIの認証検証は継続します。

## 5. ログアウトと期限切れを扱う

ログアウトは同一originのPOSTで、サーバー側のセッションとCookieを削除します。保存しておいた古いCookieを再送しても、業務Route Handlerは401を返します。再ログイン時もセッションIDを作り直し、前のIDを無効にします。

セッションは単一Node.jsプロセスのメモリー内なので、Next.jsの再起動で消えます。リフレッシュトークンを保存・使用する機能は作らず、期限後は再ログインします。ローカルで処理を追いやすい範囲に限定した選択です。

一方、**Webのログアウトは、すでに発行したBearerトークンの即時失効を意味しません**。APIはオフラインで署名を検証するため、取得済みJWTは有効期限まで使われる場合があります。グループの削除やユーザー無効化を即時反映する保証もありません。この境界は、後続の本番運用設計へ残します。

## 6. 操作者を業務処理へ渡す

以前はローカル確認用の操作者local-adminを使っていました。今回は、商品・売上・CSVのサービスへ、認証したユーザーのsubを渡します。

売上の登録・訂正・取消・CSV取り込みの履歴に操作者が残ります。要求キーの名前空間もユーザーごとです。同じ店舗の管理者は同じ売上を参照できますが、別ユーザーが同じ要求キーを使う操作まで同一要求として扱いません。

CSVの取込元売上IDによる重複防止は、引き続き店舗全体で共有します。別の管理者が同じ取込元IDを送っても売上は増えません。CSV出力とダウンロードは作成者だけに限定する既存の保存ルールを維持しました。

## 7. 手元でログインする

すべてsales-manager-dashboard/で実行します。AをAPI、BをNext.js、CをMiniStack・準備・テスト用とします。

各ターミナルで設定します。

```sh
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
```

Cで依存とMiniStack、架空のアカウントを準備します。

```sh
npm --prefix apps/web ci
.tools/uv/bin/uv sync --project apps/api --locked
.tools/uv/bin/uv sync --project infra/local-aws --locked --group contracts
docker compose --env-file /dev/null -f compose.yaml up -d --wait
.tools/uv/bin/uv run --project apps/api --locked sales-manager-auth
```

初回はprepared:true、商品2件・売上0件・アカウント4件です。再実行は既存のデータとパスワードを保持します。ローカル専用のログイン情報は.cache/day19-review/credentials.jsonへ権限600で保存します。このファイルをVSCodeで開き、demo-adminに対応するパスワードを手元で確認します。GitHubや実AWSのパスワードを入力する必要はありません。

AでAPIを起動し、そのまま維持します。

```sh
.tools/uv/bin/uv run --project apps/api --locked sales-manager-api \
  --env-file .cache/day19-review/api.env --port 8000
```

BでNext.jsを起動します。

```sh
API_BASE_URL=http://127.0.0.1:8000 npm --prefix apps/web run dev -- --port 3000
```

http://127.0.0.1:3000/login へアクセスしてログインし、商品・売上・集計・CSVを操作します。demo-admin-2は同じ店舗の別管理者、demo-viewerは権限なし、demo-other-storeは別店舗の管理者として比較できます。

CからトークンなしでAPIを呼ぶと、healthは200、productsは401になります。

```sh
curl -i http://127.0.0.1:8000/health
curl -i http://127.0.0.1:8000/products
```

ブラウザーでログインしてもcurlにセッションは引き継がれません。Day 18以前の無認証コマンドを最新ソースで実行した場合も401が正常です。

## 8. 自動テストで拒否するケースも確認する

BのdevだけをCtrl+Cで止めてからCで実行します。実試験にはMiniStackが必要で、AのAPIは使わず専用APIを起動します。

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests scripts/test_day11_live.py -q
.tools/uv/bin/uv run --project infra/local-aws --locked --group contracts python scripts/verify_day04_contract.py
npm --prefix apps/web test
npm --prefix apps/web run build
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day19_auth.py
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day19_auth.py --browser
```

単体テストでは、実際のRSA署名を使って改ざん・期限切れ・発行元・クライアント・グループ・JWKS障害を確認します。既存の業務単体テストはidentityをモックし、認証そのものの試験と役割を分けています。実行時に認証を無効にするフラグは追加していません。

実接続試験では、MiniStackのCognitoで取得したトークンを使って、署名・グループの検証、商品・売上・履歴、集計、CSVの取り込みと出力を確認しました。ブラウザーでは、ログイン、サーバー描画、書込ルート、Cookie、CSRF拒否、ログアウト後の旧Cookie拒否、390px表示を確認しています。

詳細な件数と未検証事項は[確認記録](https://github.com/hirolisberger/sales-manager-dashboard/blob/day19/docs/DAY19_REVIEW.md)、各コマンドとA/B/Cの役割は[手順書](https://github.com/hirolisberger/sales-manager-dashboard/blob/day19/docs/DAY19_COMMANDS.md)にまとめます。どちらもday19タグ作成後に有効になるリンクです。

## つまずきと対処

- productsが401：Day 19から認証が必要です。API停止と混同せず、画面からログインします。
- ログインが503：MiniStackとAPI、生成したapi.envのCognito設定を確認します。healthだけ200でも認証先が使えるとは限りません。
- 再起動後にログイン画面へ戻る：Next.jsのメモリーセッションが消えたため、再ログインします。業務データは消えません。
- API仕様検証でyamlが見つからない：同期・実行の両方へ--group contractsを付けます。
- devからstartへ切り替える：Bのdevを止めてbuildし、AとMiniStackを維持してstartします。セッションは作り直し、データは同じ保存先を使います。

## まとめと次回

今回は、CognitoでのログインとAPIの署名・権限検証をつなぎ、Next.jsにはサーバー側セッションを追加しました。画面とAPIの両方で確認し、履歴に認証した操作者を渡せるようになりました。

実AWS、IAM、HTTPS、MFA/PKCE、即時JWT失効、共有セッション、分散レート制限、負荷試験は未検証です。現在のHTTP・メモリーセッションを公開運用へそのまま使わず、Day 22〜23で共有保存先・Secure Cookie・本番Cognitoと合わせて検証します。

Day 19のレビュー承認後、開始指示を受けてDay 20の結合・E2E確認へ進みます。Qiitaへの投稿は別途の指示を待ちます。
