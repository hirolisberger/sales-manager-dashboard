import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { RefreshButton } from "@/components/refresh-button";
import { SaleLines, yen } from "@/components/sale-lines";
import { productId } from "@/lib/product-input";
import { readSales } from "@/lib/sale-management-api";
import { requireWebSession } from "@/lib/web-session";
export default async function SaleDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireWebSession();
  await connection();
  const { id } = await params;
  if (!productId.test(id)) notFound();
  const search = await searchParams;
  const cursor = search.history_cursor;
  const validQuery =
    Object.entries(search).every(
      ([k, v]) =>
        ["history_cursor", "saved"].includes(k) && typeof v === "string",
    ) &&
    (cursor === undefined ||
      (typeof cursor === "string" &&
        cursor.length > 0 &&
        cursor.length <= 4096));
  const result = await readSales((api) => api.get(id));
  if (!result.ok && result.code === "SALE_NOT_FOUND") notFound();
  if (!result.ok) return <ConnectionError requestId={result.requestId} />;
  const sale = result.data.sale;
  const history = validQuery
    ? await readSales((api) => api.revisions(id, cursor as string | undefined))
    : undefined;
  const reset = `/sales/${id}`;
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SALE DETAIL</p>
          <h1>売上詳細</h1>
          <p className="sale-id">{sale.id}</p>
        </div>
        <Link href="/sales" prefetch={false} className="text-link">
          売上検索へ
        </Link>
      </div>
      {search.saved === "1" && (
        <p className="success-notice" role="status">
          保存が完了しました。現在の売上を取得し直しています。
        </p>
      )}
      <section className="panel sale-detail-panel">
        <div className="panel-heading">
          <div>
            <h2>{sale.sale_date}の売上</h2>
            <p>
              状態：{sale.status === "confirmed" ? "有効" : "取消済み"} /
              現在の版：{sale.version}
            </p>
          </div>
          <RefreshButton />
        </div>
        <SaleLines sale={sale} searchLinks />
        <div className="sale-total">
          <span>売上全体（税込）</span>
          <strong id="detail-sale-total">
            {yen.format(sale.total_amount_yen)}
          </strong>
        </div>
        <p className="panel-footnote">
          保存時点の商品コード・名称・実売単価を表示しています。
        </p>
        <div className="form-actions">
          {sale.status === "confirmed" ? (
            <>
              <Link
                className="button secondary"
                prefetch={false}
                href={`/sales/${id}/edit`}
              >
                売上を訂正
              </Link>
              <Link
                className="text-link danger-text"
                prefetch={false}
                href={`/sales/${id}/cancel`}
              >
                売上を取消
              </Link>
            </>
          ) : (
            <p>取消済みの売上は訂正・再取消・復活できません。</p>
          )}
        </div>
      </section>
      <section className="panel revision-panel">
        <div className="panel-heading">
          <div>
            <h2>変更履歴</h2>
            <p>版の昇順・1ページ10件。理由と変更前後を確認できます。</p>
          </div>
        </div>
        {!validQuery || (!history?.ok && history?.code === "INVALID_CURSOR") ? (
          <div className="empty-state">
            <h3>履歴のページ指定を確認してください</h3>
            <Link className="text-link" href={reset} prefetch={false}>
              履歴を最初から取得
            </Link>
          </div>
        ) : !history?.ok ? (
          <ConnectionError requestId={history?.requestId} />
        ) : (
          <>
            {history.data.items.length === 0 ? (
              <p className="empty-state">このページに履歴はありません。</p>
            ) : (
              history.data.items.map((r) => (
                <article className="revision-entry" key={r.version}>
                  <h3>
                    版{r.version}：
                    {
                      { created: "登録", corrected: "訂正", cancelled: "取消" }[
                        r.operation
                      ]
                    }
                  </h3>
                  <p>操作日時（UTC）：{r.occurred_at}</p>
                  <p>操作者：{r.actor_id}</p>
                  <p className="revision-reason">
                    理由：{r.reason ?? "登録時の記録"}
                  </p>
                  <p>
                    計上日：{r.before?.sale_date ?? "—"} → {r.after.sale_date} /
                    金額：
                    {r.before ? yen.format(r.before.total_amount_yen) : "—"} →{" "}
                    {yen.format(r.after.total_amount_yen)}
                  </p>
                  <details>
                    <summary>変更前後の明細</summary>
                    {r.before && (
                      <>
                        <h4>変更前</h4>
                        <SaleLines sale={r.before} />
                      </>
                    )}
                    <h4>変更後</h4>
                    <SaleLines sale={r.after} />
                  </details>
                </article>
              ))
            )}
            <div className="pagination">
              {cursor && (
                <Link className="text-link" href={reset} prefetch={false}>
                  履歴の最初のページ
                </Link>
              )}
              {history.data.next_cursor && (
                <Link
                  className="button secondary"
                  href={`${reset}?${new URLSearchParams({ history_cursor: history.data.next_cursor })}`}
                  prefetch={false}
                >
                  履歴の次のページ
                </Link>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}
