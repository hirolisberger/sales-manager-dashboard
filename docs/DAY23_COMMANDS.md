# Day 23のローカル検証

すべて **ターミナルC** で `sales-manager-dashboard/` を開き、各行を順番に実行する。AのFastAPI、BのNext.jsは起動不要。Docker Desktopを起動しておく。ここではAWSの認証情報を使わず、AWSのスタック作成、ECRへの送信、公開は行わない。

## 1. 準備

```sh
git branch --show-current
export PATH="$PWD/.tools/node-v24.22.2-darwin-arm64/bin:$PWD/.tools/uv/bin:$PATH"
export UV_CACHE_DIR="$PWD/.cache/uv"
export npm_config_cache="$PWD/.cache/npm"
export NEXT_TELEMETRY_DISABLED=1
node --version
.tools/uv/bin/uv --version
```

- 作業中は `feature/day23` を確認する。すでにこのブランチなら切り替えは不要。
- macOS arm64の[開発環境](DEVELOPMENT.md)に合わせた例。`export` の範囲はこのターミナルと子プロセス。Node.js 24.22.2とuv 0.13.6を使う。
- 依存が未導入、またはロックファイルが変わっている場合は以下を実行する。`npm ci` は既存の `node_modules` を作り直すため、手動でNext.jsを動かしている場合は先にBでCtrl+Cを押す。

```sh
.tools/uv/bin/uv sync --project apps/api --locked
npm --prefix apps/web ci
```

1行目はPython 3.14.9のAPI用仮想環境にMangumを含む依存を同期する。2行目はWeb用AWS SDKなどをロック通りに導入する。

## 2. AWSに接続せずにテストする

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest apps/api/tests/test_lambda_handler.py -q
npm --prefix apps/web run typecheck
npm --prefix apps/web test
```

1行目はLambdaの設定不足、誤った接続先、秘密情報の参照範囲、署名鍵とJWKSなど20件。うち4件は実際のLambdaハンドラーに模擬イベントを渡す。実行時に作った鍵で署名を確認し、商品登録の201、売上0件のCSV作成の201と取得の200、未認証の401、他店舗管理者の403を検査する。AWSの応答は模擬している。2行目はTypeScriptの検査で、エラーが出ずにプロンプトが戻れば成功。3行目はNodeの全529件で `fail 0` を確認する。

停止後の照会処理だけを手元で試す場合、次の8件はAWSの応答を模擬する。手順1の仮想環境を使い、AWSへのログインは不要。

```sh
.tools/uv/bin/uv run --project apps/api --locked pytest scripts/test_day23_web.py -k after_stop -q
```

## 3. MiniStackでイベントの受け渡しを検証する

```sh
docker compose --env-file /dev/null -f compose.yaml up -d --wait
docker compose --env-file /dev/null -f compose.yaml ps
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day23_lambda.py
```

- 1行目はMiniStackをバックグラウンド起動する。同じプロジェクトのMiniStackがすでに動いていれば2行目からでよい。別のプロジェクトが4566番を使用中の場合は対象を確認する。
- 2行目で `healthy` と `127.0.0.1:4566` を確認する。
- 3行目はWeb側のTypeScriptとPython側のMangumを起動する。AWSのInvoke呼び出しの部分をローカルのパイプでつなぐ。セッション用の一時テーブルでは、別々のクライアントで書き込み・読み取り・削除を行う。売上確認には別の一時テーブル、S3、Cognitoを使う。既存の売上に初期データを追加しない。

成功時のJSONで `status` が `passed`、`real_aws` が `false`、`shared_session_create_read_delete` が `true`、`check_count` が `8` になる。`cleanup` に一時テーブル2つ、ユーザープール、バケットの片付けが計4件並ぶ。

## 4. 画面からの一連の操作も確認する

```sh
.tools/uv/bin/uv run --project apps/api --locked python scripts/verify_day20_e2e.py
```

手順3のMiniStackを起動したまま実行する。ローカルのHTTP接続でAPIを8項目、Chromeで4シナリオ確認する。専用APIと独立したNext.js本番ビルドはスクリプトが用意する。ブラウザーが見つからない場合は[Day 20の手順](DAY20_COMMANDS.md)を確認する。手順3と4は異なる通信経路を試験している。

## 5. 配備用のコンテナをローカルで確認する

初回はベースイメージと依存を取得する。Apple Siliconでは `linux/amd64` の実行が必要。Dockerのローカルタグ `sales-manager-api:day23` と `sales-manager-web:day23` を使う。既存の同名イメージがあれば参照先が新しいビルドに変わる。

```sh
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -t sales-manager-api:day23 -f infra/aws/api.Dockerfile apps/api
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -t sales-manager-web:day23 -f infra/aws/web.Dockerfile apps/web
bash scripts/verify_day23_images.sh
```

- 1行目はPythonのLambdaイメージを作る。2行目はNext.jsのstandalone出力とLambda Web Adapterをまとめる。`--load` でローカルのDockerに読み込む。イメージの送信は行わない。
- 3行目は2つのコンテナを外部通信なし・読み取り専用で起動する。`API image OK` と `Web image OK` を確認する。ログインページ、CSVひな型、許可されていない書き込みの拒否を確認する。ここでのHTTP確認はコンテナ内部で完結し、ブラウザーで開けるURLは発行しない。
- 検証用コンテナは自動終了し、ローカルイメージは残る。この試験はLambdaサービスの実行環境や実際のAPI Gatewayからの通信を再現しない。

### 初回配備後にAPIだけを修正した場合

今回の修正版は別タグで作成済み。イメージを削除した場合やソースを再変更した場合だけ、次の1行目からやり直す。2行目は修正版の中のPythonソースを手元と照合し、AWSモードの起動条件を外部通信なしで確認する。通常の `:day23` タグに初回のイメージを残している場合、そちらを指定するとソースの不一致で止まる。

```sh
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -t sales-manager-api:day23-fix -f infra/aws/api.Dockerfile apps/api
bash scripts/verify_day23_images.sh --api-fix
```

`API image OK` を確認する。AWSへの送信は行わない。[非公開のままAPIだけを更新する手順](DAY23_API_UPDATE.md)は別途検証担当者が行う。

## 6. 検証後

この手順でMiniStackを起動し、使い終えたときだけ次を実行する。既存データを残すため、ボリューム削除は行わない。

```sh
docker compose --env-file /dev/null -f compose.yaml stop
```

ここまでがローカルでの検証範囲。[実AWSでの準備と段階ごとの作業](DAY23_AWS.md)は別途許可を得てから進める。
