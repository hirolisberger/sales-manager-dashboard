import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { SaleCancelForm } from "@/components/sale-cancel-form";
import { SaleLines, yen } from "@/components/sale-lines";
import { productId } from "@/lib/product-input";
import { readSales } from "@/lib/sale-management-api";
import { requireWebSession } from "@/lib/web-session";
export default async function CancelSale({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireWebSession();
  await connection();
  const { id } = await params;
  if (!productId.test(id)) notFound();
  const result = await readSales((api) => api.get(id));
  if (!result.ok && result.code === "SALE_NOT_FOUND") notFound();
  if (!result.ok) return <ConnectionError requestId={result.requestId} />;
  const snap = result.data;
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">CANCEL SALE</p>
          <h1>売上の取消</h1>
          <p>
            計上日：{snap.sale.sale_date} / 現在の版：{snap.sale.version}
          </p>
        </div>
        <Link href={`/sales/${id}`} prefetch={false} className="text-link">
          詳細へ戻る
        </Link>
      </div>
      <section className="panel">
        <SaleLines sale={snap.sale} />
        <p className="panel-footnote">
          取消対象の金額：{yen.format(snap.sale.total_amount_yen)}
        </p>
      </section>
      {snap.sale.status === "cancelled" ? (
        <p className="empty-state">この売上は取消済みです。</p>
      ) : (
        <SaleCancelForm key={snap.etag} snapshot={snap} />
      )}
    </>
  );
}
