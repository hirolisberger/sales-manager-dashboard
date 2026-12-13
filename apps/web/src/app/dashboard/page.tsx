import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ConnectionError } from "@/components/connection-error";
import { ExportButton } from "@/components/export-button";
import { RefreshButton } from "@/components/refresh-button";
import { ReportChart } from "@/components/report-chart";
import { readReports } from "@/lib/report-api";
import { dashboardQuery } from "@/lib/report-input";
import { saleChoices } from "@/lib/sale-choices";
import { japanDate } from "@/lib/sale-input";
import { requireWebSession } from "@/lib/web-session";
export const metadata: Metadata = { title: "売上ダッシュボード" };
const yen = new Intl.NumberFormat("ja-JP", {
  style: "currency",
  currency: "JPY",
});
const count = new Intl.NumberFormat("ja-JP");
export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireWebSession();
  await connection();
  const today = japanDate();
  const parsed = dashboardQuery(await searchParams, today);
  const query = parsed.ok ? parsed.query : undefined;
  const [result, choices] = await Promise.all([
    query ? readReports(query) : undefined,
    saleChoices(false),
  ]);
  const names = new Map(
    choices.ok ? choices.products.map((p) => [p.id, p] as const) : [],
  );
  const errorCode = result && !result.ok ? result.code : "";
  const budget = [
    "QUERY_BUDGET_EXCEEDED",
    "REPORT_BUDGET_EXCEEDED",
    "REPORT_LIMIT_EXCEEDED",
  ].includes(errorCode);
  const changed = ["REPORT_CHANGED", "INCONSISTENT_REPORT"].includes(errorCode);
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SALES OVERVIEW</p>
          <h1>売上ダッシュボード</h1>
          <p className="page-description">
            過去の期間を選び、売上の推移と商品別の内訳を確認します。
          </p>
        </div>
        <RefreshButton />
      </div>
      <section className="panel dashboard-filter">
        <div className="panel-heading">
          <div>
            <h2>集計条件</h2>
            <p>計上日の開始・終了日を含みます。取消済みの売上は除きます。</p>
          </div>
        </div>
        <form className="dashboard-form" action="/dashboard">
          <div className="field">
            <label htmlFor="dashboard-start">開始日</label>
            <input
              id="dashboard-start"
              name="start_date"
              type="date"
              required
              defaultValue={query?.start_date ?? `${today.slice(0, 8)}01`}
            />
          </div>
          <div className="field">
            <label htmlFor="dashboard-end">終了日</label>
            <input
              id="dashboard-end"
              name="end_date"
              type="date"
              required
              defaultValue={query?.end_date ?? today}
            />
          </div>
          <div className="field">
            <label htmlFor="dashboard-group">集計単位</label>
            <select
              id="dashboard-group"
              name="group_by"
              defaultValue={query?.group_by ?? "day"}
            >
              <option value="day">日別</option>
              <option value="month">月別</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="dashboard-product">商品</label>
            <select
              id="dashboard-product"
              name="product_id"
              defaultValue={query?.product_id ?? ""}
            >
              <option value="">すべての商品</option>
              {query?.product_id && !names.has(query.product_id) && (
                <option value={query.product_id}>
                  指定中の商品（名称未取得）
                </option>
              )}
              {choices.ok &&
                choices.products.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name} / {p.code}
                    {p.is_active ? "" : "（無効）"}
                  </option>
                ))}
            </select>
          </div>
          <button className="button primary" type="submit">
            集計する
          </button>
        </form>
        {!choices.ok && (
          <p className="panel-footnote">
            商品名を取得できませんでした。集計結果は商品IDで表示します。商品候補は最大1,000件です。
          </p>
        )}
      </section>
      {!parsed.ok ? (
        <section className="panel empty-state" role="alert">
          <h2>集計条件を確認してください</h2>
          <p>{parsed.message}</p>
          <Link href="/dashboard" prefetch={false} className="text-link">
            条件を初期化
          </Link>
        </section>
      ) : !result?.ok ? (
        <section className="panel">
          {budget || changed ? (
            <div className="empty-state" role="alert">
              <h2>
                {budget
                  ? "集計範囲を小さくして再実行してください"
                  : "集計結果をそろえて取得できませんでした"}
              </h2>
              <p>
                {budget
                  ? "期間や対象商品を見直してください。途中の合計は表示していません。"
                  : "取得中に売上が変更された可能性があります。もう一度取得してください。"}
              </p>
              {result?.requestId && (
                <p className="request-id">確認ID: {result.requestId}</p>
              )}
              <RefreshButton />
            </div>
          ) : (
            <ConnectionError requestId={result?.requestId} />
          )}
        </section>
      ) : (
        <>
          <div className="dashboard-period">
            <p>
              {query?.start_date} 〜 {query?.end_date} /{" "}
              {query?.group_by === "day" ? "日別" : "月別"}
            </p>
            <span className="status-badge active">有効な売上のみ</span>
          </div>
          <section className="metric-grid" aria-label="売上の主要指標">
            <article className="panel metric">
              <p>総売上（税込）</p>
              <strong id="metric-amount">
                {yen.format(result.data.time.amount_yen)}
              </strong>
              <span>選択した商品・期間の金額</span>
            </article>
            <article className="panel metric">
              <p>売上件数</p>
              <strong id="metric-sales">
                {count.format(result.data.time.sale_count)}
                <small>件</small>
              </strong>
              <span>同じ売上は1件として数えます</span>
            </article>
            <article className="panel metric">
              <p>販売数量</p>
              <strong id="metric-quantity">
                {count.format(result.data.time.quantity)}
              </strong>
              <span>対象明細の数量合計</span>
            </article>
          </section>
          {result.data.time.sale_count === 0 && (
            <div className="panel empty-state">
              <h2>対象期間の有効な売上はありません</h2>
              <p>期間や商品を変更するか、売上を登録してください。</p>
              <Link href="/sales/new" prefetch={false} className="text-link">
                売上を登録する
              </Link>
            </div>
          )}
          <section className="panel dashboard-trend">
            <div className="panel-heading">
              <div>
                <h2>売上推移</h2>
                <p>日付の空白は0で補っています。</p>
              </div>
            </div>
            <ReportChart report={result.data.time} />
            <details className="report-details">
              <summary>集計明細を表示</summary>
              <div className="table-scroll">
                <table id="report-time-table">
                  <caption className="sr-only">
                    日別・月別集計の正確な値
                  </caption>
                  <thead>
                    <tr>
                      <th>期間</th>
                      <th>売上（税込）</th>
                      <th>件数</th>
                      <th>数量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.time.rows.map((row) => (
                      <tr key={row.bucket}>
                        <th scope="row">{row.bucket}</th>
                        <td>{yen.format(row.amount_yen)}</td>
                        <td>{count.format(row.sale_count)}</td>
                        <td>{count.format(row.quantity)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>
          <section className="panel dashboard-products">
            <div className="panel-heading">
              <div>
                <h2>商品別売上</h2>
                <p>
                  商品名は現在のマスタです。取引時の商品名は売上詳細で確認できます。
                </p>
              </div>
            </div>
            {result.data.products.rows.length === 0 ? (
              <p className="empty-state">対象の商品はありません</p>
            ) : (
              <div className="table-scroll">
                <table id="report-product-table">
                  <caption className="sr-only">
                    商品別の売上・件数・数量
                  </caption>
                  <thead>
                    <tr>
                      <th>商品</th>
                      <th>売上（税込）</th>
                      <th>件数</th>
                      <th>数量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.products.rows.map((row) => {
                      const product = names.get(row.product_id);
                      return (
                        <tr key={row.product_id}>
                          <th scope="row">
                            {product?.name ?? "名称未取得の商品"}
                            {product && !product.is_active && (
                              <span className="status-badge inactive">
                                無効
                              </span>
                            )}
                            <small className="saved-product-code report-product-id">
                              {product?.code ?? row.product_id}
                            </small>
                          </th>
                          <td>{yen.format(row.amount_yen)}</td>
                          <td>{count.format(row.sale_count)}</td>
                          <td>{count.format(row.quantity)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="panel-footnote">
              商品別の件数を足して全体の売上件数にはしません。同じ売上に複数の商品が含まれる場合があります。
            </p>
          </section>
          <section className="panel export-panel">
            <div className="panel-heading">
              <div>
                <h2>この条件でCSV出力</h2>
                <p>日別・月別にかかわらず、選択期間の明細を出力します。</p>
              </div>
            </div>
            <ExportButton
              key={JSON.stringify(query)}
              criteria={{
                start_date: result.data.time.start_date,
                end_date: result.data.time.end_date,
                ...(query?.product_id ? { product_id: query.product_id } : {}),
              }}
              expected={result.data.time}
            />
          </section>
          <p className="workspace-note">
            集計は取得時点の現在版です。複数の読み取り全体を同じ時点に固定する保証はありません。
          </p>
        </>
      )}
    </>
  );
}
