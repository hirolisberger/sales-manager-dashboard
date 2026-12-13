import Link from "next/link";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { RefreshButton } from "@/components/refresh-button";
import { readProducts } from "@/lib/product-api";
import { productQuery } from "@/lib/product-input";
import { requireWebSession } from "@/lib/web-session";

const yen = new Intl.NumberFormat("ja-JP", {
  style: "currency",
  currency: "JPY",
});
export default async function Products({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireWebSession();
  await connection();
  const params = await searchParams;
  const query = productQuery(params);
  const result = query.ok
    ? await readProducts((api) => api.list(query.active, query.cursor))
    : undefined;
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">PRODUCTS</p>
          <h1>商品管理</h1>
          <p className="page-description">
            販売する商品と、税込標準単価を管理します。
          </p>
        </div>
        <Link className="button primary" href="/products/new" prefetch={false}>
          ＋ 商品を登録
        </Link>
      </div>
      {params.saved === "1" && (
        <p className="success-notice" role="status">
          保存が完了しました。一覧は最新の状態を取得しています。
        </p>
      )}
      <section className="panel" aria-labelledby="list-title">
        <div className="panel-heading">
          <div>
            <h2 id="list-title">商品一覧</h2>
            <p>商品ID順・1ページ10件。利用状態で絞り込めます。</p>
          </div>
          <RefreshButton />
        </div>
        <form className="filter-form" action="/products">
          <label htmlFor="filter-active">利用状態</label>
          <select
            id="filter-active"
            name="active"
            defaultValue={query.ok ? query.active : "all"}
          >
            <option value="all">すべて</option>
            <option value="true">有効</option>
            <option value="false">無効</option>
          </select>
          <button className="button secondary" type="submit">
            絞り込む
          </button>
        </form>
        {!query.ok ? (
          <div className="empty-state">
            <h3>検索条件を確認してください</h3>
            <Link href="/products" className="text-link" prefetch={false}>
              一覧を最初から取得
            </Link>
          </div>
        ) : !result?.ok ? (
          result?.code === "INVALID_CURSOR" ? (
            <div className="empty-state">
              <h3>ページの有効期限が切れたか、条件が変わりました</h3>
              <Link
                className="text-link"
                href={`/products?active=${query.active}`}
                prefetch={false}
              >
                一覧を最初から取得
              </Link>
            </div>
          ) : (
            <ConnectionError requestId={result?.requestId} />
          )
        ) : (
          <>
            {result.data.items.length === 0 ? (
              <div className="empty-state">
                <h3>該当する商品はありません</h3>
                <p>条件を変えるか、新しい商品を登録してください。</p>
              </div>
            ) : (
              <div className="table-scroll">
                <table>
                  <caption className="sr-only">商品の一覧</caption>
                  <thead>
                    <tr>
                      <th scope="col">商品</th>
                      <th scope="col">商品コード</th>
                      <th scope="col" className="amount">
                        税込標準単価
                      </th>
                      <th scope="col">状態</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.items.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">{item.name}</th>
                        <td className="product-code">{item.code}</td>
                        <td className="amount">
                          {yen.format(item.default_unit_price_yen)}
                        </td>
                        <td>
                          <span
                            className={`status-badge ${item.is_active ? "active" : "inactive"}`}
                          >
                            {item.is_active ? "有効" : "無効"}
                          </span>
                        </td>
                        <td>
                          <Link
                            className="text-link"
                            href={`/products/${item.id}/edit`}
                            prefetch={false}
                            aria-label={`${item.name}を編集`}
                          >
                            編集
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="pagination">
              {query.cursor && (
                <Link
                  href={`/products?active=${query.active}`}
                  prefetch={false}
                  className="text-link"
                >
                  最初のページ
                </Link>
              )}
              {result.data.next_cursor && (
                <Link
                  className="button secondary"
                  href={`/products?${new URLSearchParams({ active: query.active, cursor: result.data.next_cursor })}`}
                  prefetch={false}
                >
                  次のページ
                </Link>
              )}
            </div>
          </>
        )}
      </section>
      <p className="workspace-note">
        単価の変更や無効化で、過去に登録した売上明細は変わりません。
      </p>
    </>
  );
}
