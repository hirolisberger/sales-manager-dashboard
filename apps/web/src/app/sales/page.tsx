import Link from "next/link";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { RefreshButton } from "@/components/refresh-button";
import { yen } from "@/components/sale-lines";
import { saleChoices } from "@/lib/sale-choices";
import { japanDate } from "@/lib/sale-input";
import { readSales } from "@/lib/sale-management-api";
import { saleSearch, saleSearchParams } from "@/lib/sale-search";
import { requireWebSession } from "@/lib/web-session";
export default async function Sales({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireWebSession();
  await connection();
  const params = await searchParams;
  const parsed = saleSearch(params, japanDate());
  const query = parsed.ok ? parsed.query : undefined;
  const [result, choices] = await Promise.all([
    query ? readSales((api) => api.list(query)) : undefined,
    saleChoices(false),
  ]);
  const reset = query ? `/sales?${saleSearchParams(query, false)}` : "/sales";
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SALES</p>
          <h1>売上検索</h1>
          <p className="page-description">
            計上日と商品、状態で過去の売上を検索します。
          </p>
        </div>
        <Link href="/sales/new" prefetch={false} className="button primary">
          ＋ 売上を登録
        </Link>
      </div>
      <section className="panel sales-list-panel">
        <div className="panel-heading">
          <div>
            <h2>検索条件</h2>
            <p>
              開始日と終了日を含む366日以内。計上日降順・同日内は売上ID降順、1ページ10件。
            </p>
          </div>
          <RefreshButton />
        </div>
        <form action="/sales" className="sale-search-form">
          <div className="field">
            <label htmlFor="search-start">開始日</label>
            <input
              id="search-start"
              name="start_date"
              type="date"
              required
              defaultValue={query?.start_date ?? `${japanDate().slice(0, 8)}01`}
            />
          </div>
          <div className="field">
            <label htmlFor="search-end">終了日</label>
            <input
              id="search-end"
              name="end_date"
              type="date"
              required
              defaultValue={query?.end_date ?? japanDate()}
            />
          </div>
          <div className="field">
            <label htmlFor="search-product">商品</label>
            <select
              id="search-product"
              name="product_id"
              defaultValue={query?.product_id ?? ""}
            >
              <option value="">すべての商品</option>
              {query?.product_id &&
                (!choices.ok ||
                  !choices.products.some((p) => p.id === query.product_id)) && (
                  <option value={query.product_id}>
                    指定中の商品（過去の記録）
                  </option>
                )}
              {choices.ok &&
                choices.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} / {p.code}
                    {p.is_active ? "" : "（無効）"}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="search-status">売上の状態</label>
            <select
              id="search-status"
              name="status"
              defaultValue={query?.status ?? "all"}
            >
              <option value="all">すべて</option>
              <option value="confirmed">有効な売上</option>
              <option value="cancelled">取消済み</option>
            </select>
          </div>
          <button className="button secondary" type="submit">
            検索する
          </button>
        </form>
        {!choices.ok && (
          <p className="field-help">
            商品候補を取得できませんでした。期間・状態の検索は利用できます。商品候補は最大1,000件です。
          </p>
        )}
        {!parsed.ok ? (
          <div className="empty-state" role="alert">
            <h3>検索条件を確認してください</h3>
            <p>{parsed.message}</p>
            <Link href="/sales" prefetch={false}>
              条件を初期化
            </Link>
          </div>
        ) : !result?.ok ? (
          result?.code === "INVALID_CURSOR" ? (
            <div className="empty-state">
              <h3>ページの有効期限が切れたか、条件が変わりました</h3>
              <Link className="text-link" prefetch={false} href={reset}>
                一覧を最初から取得
              </Link>
            </div>
          ) : result?.code === "QUERY_BUDGET_EXCEEDED" ? (
            <div className="empty-state" role="alert">
              <h3>検索範囲を小さくして再検索してください</h3>
              <p>読み取り上限に達したため結果を表示できませんでした。</p>
            </div>
          ) : (
            <ConnectionError requestId={result?.requestId} />
          )
        ) : (
          <>
            {result.data.items.length === 0 ? (
              <div className="empty-state">
                <h3>該当する売上はありません</h3>
                <p>
                  条件を変えて検索してください。次のページがある場合は続けて確認できます。
                </p>
              </div>
            ) : (
              <div className="table-scroll">
                <table>
                  <caption className="sr-only">売上の検索結果</caption>
                  <thead>
                    <tr>
                      <th>計上日・売上ID</th>
                      <th>状態・版</th>
                      <th>売上全体</th>
                      <th>一致する明細</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.items.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">
                          {item.sale_date}
                          <small className="saved-product-code sale-id">
                            {item.id}
                          </small>
                        </th>
                        <td>
                          <span
                            className={`status-badge ${item.status === "confirmed" ? "active" : "inactive"}`}
                          >
                            {item.status === "confirmed" ? "有効" : "取消済み"}
                          </span>
                          <small className="saved-product-code">
                            版{item.version}
                          </small>
                        </td>
                        <td>{yen.format(item.total_amount_yen)}</td>
                        <td>
                          {yen.format(item.matched_amount_yen)}
                          <small className="saved-product-code">
                            数量{item.matched_quantity}
                          </small>
                        </td>
                        <td>
                          <Link
                            className="text-link"
                            prefetch={false}
                            href={`/sales/${item.id}`}
                          >
                            詳細
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="panel-footnote">
              「一致する明細」は商品条件に合う金額・数量です。取消済みも選択条件に応じて金額を保持して表示します。この一覧は集計ではありません。
            </p>
            <div className="pagination">
              {query?.cursor && (
                <Link className="text-link" href={reset} prefetch={false}>
                  最初のページ
                </Link>
              )}
              {result.data.next_cursor && query && (
                <Link
                  className="button secondary"
                  href={`/sales?${saleSearchParams({ ...query, cursor: result.data.next_cursor })}`}
                  prefetch={false}
                >
                  次のページ
                </Link>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}
