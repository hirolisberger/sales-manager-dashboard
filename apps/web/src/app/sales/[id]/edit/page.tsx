import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { SaleForm } from "@/components/sale-form";
import { productId } from "@/lib/product-input";
import { saleChoices } from "@/lib/sale-choices";
import { japanDate } from "@/lib/sale-input";
import { readSales } from "@/lib/sale-management-api";
import { requireWebSession } from "@/lib/web-session";
export default async function EditSale({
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
  const choices =
    snap.sale.status === "confirmed" ? await saleChoices() : undefined;
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">CORRECT SALE</p>
          <h1>売上の訂正</h1>
          <p>
            現在の版：{snap.sale.version}。理由と訂正後の全明細を保存します。
          </p>
        </div>
        <Link href={`/sales/${id}`} prefetch={false} className="text-link">
          詳細へ戻る
        </Link>
      </div>
      {snap.sale.status === "cancelled" ? (
        <p className="empty-state">取消済みの売上は訂正できません。</p>
      ) : !choices?.ok ? (
        <ConnectionError requestId={choices?.requestId} />
      ) : (
        <>
          <p className="workspace-note">
            保存済みの明細は、現在の商品が無効でも数量・単価を訂正できます。新しい明細や商品変更には有効な商品を使います。
          </p>
          <SaleForm
            key={snap.etag}
            products={choices.products}
            today={japanDate()}
            snapshot={snap}
          />
        </>
      )}
    </>
  );
}
