import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { ProductForm } from "@/components/product-form";
import { readProducts } from "@/lib/product-api";
import { productId } from "@/lib/product-input";
import { requireWebSession } from "@/lib/web-session";

export default async function EditProduct({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireWebSession();
  await connection();
  const { id } = await params;
  if (!productId.test(id)) notFound();
  const result = await readProducts((api) => api.get(id));
  if (!result.ok && result.code === "PRODUCT_NOT_FOUND") notFound();
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">EDIT PRODUCT</p>
          <h1>商品の編集</h1>
          <p className="page-description">
            名称・税込標準単価・利用状態を変更できます。
          </p>
        </div>
      </div>
      <section className="panel form-panel">
        {result.ok ? (
          <>
            <p className="panel-footnote">
              現在の版：{result.data.product.version}
            </p>
            <ProductForm key={result.data.etag} snapshot={result.data} />
          </>
        ) : (
          <ConnectionError requestId={result.requestId} />
        )}
      </section>
    </>
  );
}
