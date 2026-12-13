# Day 4：API仕様書

Day 4の設計は2026-10-30に承認済み（対象21307cc）。正本はYAML形式の[OpenAPI 3.1.0](contracts/openapi.yaml)。Day 5でhealth・共通エラー、Day 7で商品4操作、Day 8で売上登録、Day 9で検索・詳細、Day 10で訂正・取消・履歴、Day 15で日別/月別・商品別集計を実装した。操作ごとのルールは[商品](PRODUCT_API.md)・[売上登録](SALE_REGISTRATION.md)・[売上検索](SALE_QUERIES.md)・[訂正取消](SALE_CHANGES.md)を参照。[保存設計](DATA_MODEL.md)、[架空データ](examples/day04-fixtures.json)、[API基盤](API_FOUNDATION.md)も参照する。

仕様の編集対象は`docs/contracts/openapi.yaml`に統一し、JSON版は置かない。検証スクリプトはPyYAML 6.0.3の`yaml.safe_load`で読み込み、同じOpenAPI・JSON Schema検証へ渡す。HTTP応答コードのキー（例`'200'`）や型名`'null'`は文字列として引用符を保つ。転記時にYAMLの数値・nullへ変換しない。[PyYAML公式資料](https://pyyaml.org/wiki/PyYAMLDocumentation)

## エンドポイント

Day 18までにhealth・商品4操作・売上6操作・集計2操作・CSV出力3操作・CSV取り込み2操作の全18操作をDay 18で実装し、Day 19の認証2操作を加えて現在は20操作。[CSV仕様](CSV_EXPORTS.md)と[確認記録](DAY17_REVIEW.md)を参照する。Day 19で認証を実装済み。

| メソッド・パス | 用途・成功応答 |
| --- | --- |
| GET /health | 匿名ヘルスチェック、200 |
| GET /products | 商品一覧、200・items/next_cursor |
| POST /products | 商品登録、201・Product |
| GET /products/{product_id} | 商品詳細、200・Product |
| PATCH /products/{product_id} | 名称・標準単価・利用可否の部分更新、200・Product |
| GET /sales | 期間・商品・状態で絞った一覧、200・items/next_cursor |
| POST /sales | 売上登録、201・Sale |
| GET /sales/{sale_id} | 売上詳細、200・Sale |
| PATCH /sales/{sale_id} | 計上日・明細全体・理由による訂正、200・Sale |
| POST /sales/{sale_id}/cancel | 理由を付けた取消、200・Sale |
| GET /sales/{sale_id}/revisions | 変更履歴、200・items/next_cursor |
| GET /reports/sales | 期間・商品・group_by=day/monthの集計、200 |
| GET /reports/products | 同じ条件の商品別集計、200 |
| POST /exports/sales | 条件のCSVを同期生成・S3保存後に201・ExportJob |
| GET /exports/{job_id} | 保存した出力情報、200。期限後410 |
| GET /exports/{job_id}/download | 検証済みCSVの配信、200。期限後410 |

商品コード・売上IDは変更不可。DELETEは設けない。商品更新の本文は最低1項目。売上訂正の本文は`sale_date`、1〜50件の`lines`、空白だけでない`reason`をすべて必須にし、任意項目の部分更新とは分ける。取消理由も必須。

## 共通の境界

- JSONの未知フィールドを拒否する。金額・数量・版は厳密な整数とし、`1.0`、bool、数値文字列も拒否する。
- JSON Schemaの`integer`だけでは`1.0`の字句まで拒否できない。設計検証には厳格な型チェッカーを追加した。Day 5で厳格な共通モデルと試験用HTTPルートを検証し、商品・売上の具体的な入力モデルは各Dayで実装する。
- サーバーが明細ID・商品スナップショット・金額・状態・版・操作者・日時を確定する。クライアントは合計や操作者を指定できない。
- 日付は`YYYY-MM-DD`、時刻はUTCのタイムゾーン付きISO 8601、IDはUUID。版は1〜2,147,483,647で上限到達時は更新を拒否する。
- 商品単価・売上合計の上限は[保存設計](DATA_MODEL.md)を参照。集計結果もJavaScriptの安全な整数上限9,007,199,254,740,991を超えたらエラーにし、精度を落として返さない。
- `/health`と`/auth/login`以外の業務API・`/auth/me`は、Day 19でBearer JWTと店舗の管理者権限を必須にした。現在もlocal/test専用で、認証がなくても実AWSへ公開しない。

## 絞り込み・集計・ページング

売上一覧・集計・CSVでは`start_date`と`end_date`を必須にする。終了日を含む1〜366日を指定でき、検索には未来を含む期間も使える。登録・訂正の計上日はJST本日以前に限る。年9999の末日など、翌日を表現できない終了日は範囲エラーにする。実装時にこれらの相関条件を検証する。

売上一覧の`status`は`all`（既定）・`confirmed`・`cancelled`。集計とCSVはconfirmedに固定する。`product_id`指定時は対象明細だけの金額・数量を使う。一覧の`total_amount_yen`は元の売上全体、`matched_amount_yen`と`matched_quantity`は絞り込み後を示す。詳細のlinesは常に全明細。

一覧・履歴の`limit`は1〜100、既定50。空のitemsとnullのnext_cursorが終端。無効・改ざん・期限切れ・他条件のカーソルは400とする。内部QueryのページングとAPIのページングは同じではない。Day 9で[保存設計のページング](DATA_MODEL.md#ページング)を売上検索に実装した。1要求は最大1,000 Queryとし、上限なら部分結果を返さず503にする。

売上集計は金額・数量・重複を除いた売上件数と、日別/月別の0補完済みrowsを返す。商品別は商品IDをキーにし、複数商品の売上件数を単純合計しない。複数リクエストにまたがる同時更新時のスナップショットは保証しない。

## 更新前提条件と冪等性

すべてのPOST/PATCHでUUIDの`Idempotency-Key`を必須にする。商品PATCH・売上PATCH・取消POSTでは、直前の詳細取得で受け取った強いETag（例`"v1"`）を`If-Match`へ渡す。単一のこの形式だけを受け付け、ワイルドカードや弱いETagは受け付けない。

```http
PATCH /sales/00000000-0000-4000-8000-000000000003
Content-Type: application/json
If-Match: "v1"
Idempotency-Key: 00000000-0000-4000-8000-000000000099
```

成功応答には更新後のETagを返す。再送は同じ要求キー・本文・パス・メソッド・If-Matchなら、**最初に保存した成功応答**を元のステータスとETagで返し、`Idempotency-Replayed: true`を付ける。既に後から訂正されていても再送応答を現在版に差し替えない。現在状態はGETで取得する。

要求内容が違うキー再利用は409、初回要求のIf-Match不一致は412、必須If-Match不足は428。商品の再送・版条件はDay 7、売上登録の再送はDay 8、訂正/取消の再送・版条件はDay 10で実装した。同じ要求の照合を現在版の検査より先に行う。認証前はサーバー固定のlocal-adminを使いlocal/test専用とする。認証・権限の確認は最終形で再送時も必須。[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match)、[RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html#section-3)

## エラー形式

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "売上が更新されています。再取得してください。",
    "request_id": "00000000-0000-4000-8000-000000000090",
    "details": []
  }
}
```

| HTTP | 主なコード・条件 |
| --- | --- |
| 400 | INVALID_JSON / INVALID_CURSOR / INVALID_HEADER |
| 401 | UNAUTHENTICATED。WWW-Authenticateも返す |
| 403 | FORBIDDEN |
| 404 | NOT_FOUND（Day 5の不明パス）/ PRODUCT_NOT_FOUND / SALE_NOT_FOUND / EXPORT_NOT_FOUND |
| 405 | METHOD_NOT_ALLOWED。Allowを保持 |
| 409 | PRODUCT_CODE_CONFLICT / IDEMPOTENCY_CONFLICT / PRODUCT_INACTIVE / PRODUCT_CHANGED（売上保存前の商品版変更） / SALE_CANCELLED / VERSION_LIMIT_EXCEEDED（商品・売上の版上限） |
| 412 | VERSION_CONFLICT。取得していない商品の内部版競合は再検証し、必要なら409へ変換する |
| 422 | VALIDATION_ERROR / PERIOD_TOO_LONG / FUTURE_SALE_DATE / AMOUNT_LIMIT_EXCEEDED |
| 428 | PRECONDITION_REQUIRED |
| 503 | TEMPORARILY_UNAVAILABLE / QUERY_BUDGET_EXCEEDED。再試行可能な場合はRetry-After |
| 500 | INTERNAL_ERROR。内部の例外メッセージを返さない |

detailsの各要素は`path`、`code`、`message`。内部スタック、トークン、AWS資格情報や入力全体をエラーへ返さない。OpenAPIの共通エラー応答は候補集合で、全操作がすべてのエラーを発生させる意味ではない。

## Day 17のCSV出力

当初の非同期案を上限付き同期生成へ具体化した。POSTは生成・S3保存と出力情報の確定後に201を返し、状態はcompletedだけ。同じ要求キー・条件は最初の結果を再送し、条件が異なれば409。GET情報・ダウンロードは完了から24時間で410となり、自動削除期限とは分ける。download_urlはAPI内の相対パス。S3署名付きURLを返さず、/exports/{job_id}/downloadでサイズ・SHA-256を照合して配信する。最大10,000明細・2MiB。

S3とDynamoDBは一つのトランザクションではなく、成否不明時には未参照オブジェクトが残りうる。[CSV仕様](CSV_EXPORTS.md)に再送・保持・残課題を記載した。Day 17時点では操作者local-admin固定だったが、Day 19から検証したsubを使う。業務APIはlocal/test専用で、awsモードはSDK生成前に拒否する。YAMLのBearerAuthをDay 19で適用済み。

## 検証資料

[DAY4_REVIEW.md](DAY4_REVIEW.md)にコマンド・期待値・確認範囲を記録する。仕様は[OpenAPI 3.1.0仕様](https://spec.openapis.org/oas/v3.1.0.html)に従う。確認日は2026-10-30。

## Day 11の参照画面

[画面基盤](WEB_FOUNDATION.md)は既存のGET /health・GET /products?is_active=true&limit=3を使う。API仕様YAML・Python実装の変更はない。TypeScriptの型と表示対象フィールドの実行時検証を組み合わせ、通信失敗を画面の状態として扱う。

Day 15の集計では1,000 Query・50,000売上・商品別1,000種類を上限とする。空バケットを補い、商品別件数と全体件数を区別する。処理予算超過や同一IDの二重出現は503、整数上限超過は422で部分結果を返さない。詳細は[REPORTS.md](REPORTS.md)。

## Day 18のCSV取り込み

POST /imports/sales/previewは読取専用で200 valid=falseにも行/列エラーを返す。POST /imports/salesはcsv_text・preview_hashとUUIDのIdempotency-Keyで新規分を原子的に登録し201を返す。CSV・商品・重複情報を再検証し、状態の変化は409 PREVIEW_CHANGED。取込元IDの内容不一致はCSVエラー。同じ要求キーの結果は再送する。入出力は[OpenAPI YAML](contracts/openapi.yaml)、上限・状態・応答・ローカル制限は[取り込み仕様](CSV_IMPORTS.md)を参照。

## Day 19のログインと認証

POST /auth/loginはCognitoのログインと署名・権限検証を行い、サーバー間用途のaccess_token・token_type・expires_at・actor_id・store_idを返す。GET /auth/meと業務ルートはBearer必須。healthとloginのみ認証不要。不正/期限切れは401、管理者/店舗権限なしは403、設定/JWKS障害は503。新規2操作を含め20操作。[詳細](AUTHENTICATION.md)、[検証](DAY19_REVIEW.md)を参照。ブラウザー向けのNext.jsログイン応答はok:trueのみで、JWTを返さない。
