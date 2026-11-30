# Day 12：商品管理画面

2026-11-30作成。Day 7の[商品API](PRODUCT_API.md)を、Day 11の共通画面から操作できるようにした。Python API・API仕様YAML・保存方式・依存バージョンは変更しない。

## 画面とデータの流れ

| URL | 操作 |
| --- | --- |
| /products | 全商品／有効／無効、商品ID昇順、1ページ10件、次ページ・最初のページ |
| /products/new | 商品コード・名称・税込標準単価を登録 |
| /products/{id}/edit | 名称・税込標準単価・利用状態の編集。コードは変更不可 |
| /api/products | Next.jsのPOST中継。ブラウザーから同一originへ送る |
| /api/products/{id} | Next.jsのPATCH中継。取得したETagと要求キーを送る |

参照はServer Components → Python API。変更はClient Component → 同一originのRoute Handler → Python API。API_BASE_URLはサーバー側だけで読み、ブラウザーの任意URL・操作者・店舗・Cookie・AuthorizationをPythonへ転送しない。SDKや資格情報はフロントエンドへ持ち込まない。

未認証のlocal/test向け機能。Next.js・Pythonともloopbackで起動する。Route Handlerも公開Hostのloopback、Originとの完全一致、Sec-Fetch-Siteがあればsame-origin、JSON、実本文8KiB以下を確認する。Next.jsの内部ワーカーは別ポートを使う場合があるため、request.urlの内部portではなく公開HostとOriginを比較する。Forwarded系のヘッダーは信用しない。このチェックは認証・権限制御の代わりではなく、実AWSへの公開はDay 19以降の別作業。

## 入力と表示

- コードは大文字英数字で始まる1〜32文字。以降は大文字英数字・ハイフン・アンダースコア。
- 名称は空白だけでない1〜100 Unicodeコードポイント。前後の空白を自動削除しない。
- 税込標準単価は0〜9,999,999円。フォームはASCIIの整数表記のみ。小数・指数・符号・桁区切り・全角数字・先頭ゼロを拒否し、丸めや暗黙変換をしない。
- 入力欄のラベル、説明、aria-invalid、エラー通知、送信中の操作禁止を付ける。JSON中継でも独立に型・項目・上限を検証し、Python APIが最終的に業務ルールと保存を判断する。
- 無効化は編集フォームの利用状態で選び、「保存すると無効にする」と表示してから保存。削除しない。同じ画面から再有効化できる。過去売上のスナップショットは変えない。
- 一覧の条件変更でカーソルを引き継がない。期限切れ・再起動・別条件のカーソルは、最初から取得するリンクを表示する。絞り込み後の空結果と通信失敗を分ける。
- 商品ID不正・商品なしは404画面。API内部本文・スタック・接続先は画面へ出さず、既知コードから作った説明とUUID形式の確認IDだけを表示する。

## 更新・再送

| 状況 | 画面と送信の扱い |
| --- | --- |
| 初回送信 | crypto.randomUUIDで要求キーを1つ発行。同期refとdisabledで二重操作を止める |
| 更新 | GETで取得したETagをIf-Matchへ渡す。画面から版番号を増やさない |
| 409コード重複等の明確な拒否 | 入力を保持し修正可能にする。修正後の送信は新しいキー |
| 412版不一致 | 上書きしない。最新取得のボタンから再読込し、変更を見直す |
| タイムアウト・切断・5xx・不正成功応答 | 保存済みの可能性がある。入力を固定し、同じキー・本文・If-Matchで手動再送 |
| 成功・成功応答の再送 | 一覧へ移動し、現在の状態をGETで取得。古い再送応答を現在の商品として使わない |

Next.jsからPythonは5秒、ブラウザーからNext.jsは10秒。自動再送はしない。要求キーは開いているフォームのメモリー内だけで保持し、再読込・別タブ・ブラウザー終了には引き継がない。保存結果不明の間は画面を開いたまま同じ内容で再送する。閉じた場合は商品コードで既存登録を確認してから作業を再開する。将来のセッションをまたぐ再開・認証は今回の範囲外。

## ファイル・検証

src/app/products/が参照画面、components/product-form.tsxが操作、lib/product-input.tsが入力、product-client.tsが固定API通信と応答型確認、product-api.tsがサーバー専用参照入口、product-proxy.tsが書き込みの中継を担当する。Day 11のapi-client.tsからURL検証を共用する。

[コマンドと個別説明](DAY12_COMMANDS.md)、[実行結果・レビュー記録](DAY12_REVIEW.md)、[記事](../qiita/day12-product-management-ui.md)。公式仕様と同梱Next.jsガイドは2026-11-30に確認した。[Route Handlers](https://nextjs.org/docs/app/api-reference/file-conventions/route)、[Origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin)
