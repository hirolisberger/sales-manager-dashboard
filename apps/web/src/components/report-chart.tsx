import { barHeight, type SalesReport } from "@/lib/report-input";

const yen = new Intl.NumberFormat("ja-JP", {
  style: "currency",
  currency: "JPY",
});
export function ReportChart({ report }: { report: SalesReport }) {
  const max = Math.max(...report.rows.map((r) => r.amount_yen));
  const plotWidth = 1100;
  const step = plotWidth / report.rows.length;
  const interval = Math.max(1, Math.ceil(report.rows.length / 6));
  return (
    <figure className="report-chart">
      <svg
        viewBox="0 0 1200 280"
        role="img"
        aria-labelledby="trend-title trend-description"
      >
        <title id="trend-title">
          {`${report.group_by === "day" ? "日別" : "月別"}の売上推移`}
        </title>
        <desc id="trend-description">
          {`${report.start_date}から${report.end_date}。合計${yen.format(report.amount_yen)}。棒の高さは金額を表します。正確な値は下の集計明細表で確認できます。`}
        </desc>
        <line x1="70" x2="1170" y1="230" y2="230" stroke="#a8b9ae" />
        <text x="8" y="30" className="chart-scale">
          {yen.format(max)}
        </text>
        <text x="40" y="230" className="chart-scale">
          0
        </text>
        {report.rows.map((row, i) => {
          const h = barHeight(row.amount_yen, max);
          return (
            <g key={row.bucket}>
              <rect
                x={70 + i * step + step * 0.12}
                y={230 - h}
                width={Math.max(1, step * 0.76)}
                height={h}
                fill="#23765a"
              >
                <title>
                  {`${row.bucket}：${yen.format(row.amount_yen)}、${row.sale_count}件、数量${row.quantity}`}
                </title>
              </rect>
              {(i % interval === 0 || i === report.rows.length - 1) && (
                <text
                  x={70 + (i + 0.5) * step}
                  y="260"
                  textAnchor={
                    i === report.rows.length - 1
                      ? "end"
                      : i === 0
                        ? "start"
                        : "middle"
                  }
                  className="chart-date"
                >
                  {row.bucket}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption>
        計上日による{report.group_by === "day" ? "日別" : "月別"}
        の税込売上。金額・件数・数量は明細表でも確認できます。
      </figcaption>
    </figure>
  );
}
