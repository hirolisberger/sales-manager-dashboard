import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ExportButton } from "@/components/export-button";
import { exportQuery } from "@/lib/export-input";
import { saleChoices } from "@/lib/sale-choices";
import { japanDate } from "@/lib/sale-input";
import { requireWebSession } from "@/lib/web-session";
export const metadata: Metadata = { title: "売上CSV出力" };
export default async function Exports({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireWebSession();
  await connection();
  const today = japanDate();
  const parsed = exportQuery(await searchParams, today);
  const q = parsed.ok ? parsed.criteria : undefined;
  const choices = await saleChoices(false);
  const selected = q?.product_id;
  const unknown =
    selected &&
    (!choices.ok || !choices.products.some((p) => p.id === selected));
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SALES EXPORT</p>
          <h1>売上CSV出力</h1>
          <p className="page-description">
            有効な売上の明細を、指定期間と商品で出力します。
          </p>
        </div>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>出力条件</h2>
            <p>開始・終了日を含む最大366日。最大10,000明細・2MiB。</p>
          </div>
        </div>
        <form className="dashboard-form" action="/exports">
          <div className="field">
            <label htmlFor="export-start">開始日</label>
            <input
              type="date"
              id="export-start"
              name="start_date"
              required
              defaultValue={q?.start_date ?? `${today.slice(0, 8)}01`}
            />
          </div>
          <div className="field">
            <label htmlFor="export-end">終了日</label>
            <input
              type="date"
              id="export-end"
              name="end_date"
              required
              defaultValue={q?.end_date ?? today}
            />
          </div>
          <div className="field">
            <label htmlFor="export-product">商品</label>
            <select
              id="export-product"
              name="product_id"
              defaultValue={selected ?? ""}
            >
              <option value="">すべての商品</option>
              {unknown && (
                <option value={selected}>指定中の商品（名称未取得）</option>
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
          <button
            className="button primary"
            type="submit"
            style={{ alignSelf: "end" }}
          >
            条件を設定
          </button>
        </form>
        {!choices.ok && (
          <p className="panel-footnote">
            商品名を取得できませんでした。指定した商品IDまたは全商品で出力できます。
          </p>
        )}
      </section>
      {parsed.ok ? (
        <section className="panel export-panel">
          <div className="panel-heading">
            <div>
              <h2>CSVを作成する</h2>
              <p>
                {parsed.criteria.start_date} 〜 {parsed.criteria.end_date}
                {selected ? ` / 商品ID ${selected}` : " / すべての商品"}
              </p>
            </div>
          </div>
          <ExportButton
            key={JSON.stringify(parsed.criteria)}
            criteria={parsed.criteria}
          />
          <p className="panel-footnote">
            税込整数円、取引時の商品名、訂正後の最新版を出力し、取消済みは除きます。UTF-8（BOM付き）・CRLF。商品名などの数式候補には文字列用の接頭辞を付けます。取り込みには専用の5列テンプレートを使います。
          </p>
        </section>
      ) : (
        <section className="panel empty-state" role="alert">
          <h2>出力条件を確認してください</h2>
          <p>{parsed.message}</p>
          <Link href="/exports" prefetch={false} className="text-link">
            条件を初期化
          </Link>
        </section>
      )}
    </>
  );
}
