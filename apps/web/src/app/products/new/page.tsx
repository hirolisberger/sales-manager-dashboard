import { ProductForm } from "@/components/product-form";
export default function NewProduct() {
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">NEW PRODUCT</p>
          <h1>商品の登録</h1>
          <p className="page-description">
            商品コード・名称・税込標準単価を入力します。
          </p>
        </div>
      </div>
      <section className="panel form-panel">
        <ProductForm />
      </section>
    </>
  );
}
