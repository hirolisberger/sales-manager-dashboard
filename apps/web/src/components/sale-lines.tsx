import Link from "next/link";
import type { StoredSale } from "@/lib/sale-record";
export const yen = new Intl.NumberFormat("ja-JP", {
  style: "currency",
  currency: "JPY",
});
export function SaleLines({
  sale,
  searchLinks = false,
}: {
  sale: StoredSale;
  searchLinks?: boolean;
}) {
  return (
    <div className="table-scroll">
      <table>
        <caption className="sr-only">売上の全明細</caption>
        <thead>
          <tr>
            <th>商品</th>
            <th>税込単価</th>
            <th>数量</th>
            <th>明細金額</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((line) => (
            <tr key={line.line_id}>
              <th scope="row">
                {line.product_name}
                <small className="saved-product-code">
                  {line.product_code}
                </small>
                {searchLinks && (
                  <Link
                    className="text-link"
                    prefetch={false}
                    href={`/sales?${new URLSearchParams({ start_date: sale.sale_date, end_date: sale.sale_date, product_id: line.product_id, status: "all" })}`}
                  >
                    この商品で検索
                  </Link>
                )}
              </th>
              <td>{yen.format(line.unit_price_yen)}</td>
              <td>{line.quantity}</td>
              <td>{yen.format(line.line_amount_yen)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
