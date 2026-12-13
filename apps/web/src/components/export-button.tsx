"use client";
import { useRef, useState } from "react";
import {
  csvBytes,
  type ExportCriteria,
  type ExportJob,
  validExportJob,
} from "@/lib/export-input";
import { object, productId } from "@/lib/product-input";
import type { ReportTotals } from "@/lib/report-input";
import { sessionFetch } from "@/lib/session-fetch";
export function ExportButton({
  criteria,
  expected,
}: {
  criteria: ExportCriteria;
  expected?: ReportTotals;
}) {
  const [pending, setPending] = useState(false),
    [job, setJob] = useState<ExportJob | null>(null),
    [error, setError] = useState<{ code: string; requestId?: string } | null>(
      null,
    );
  const lock = useRef(false),
    key = useRef<string | null>(null);
  const limits = [
    "EXPORT_LIMIT_EXCEEDED",
    "REPORT_LIMIT_EXCEEDED",
    "QUERY_BUDGET_EXCEEDED",
    "REPORT_BUDGET_EXCEEDED",
  ];
  const known = [
    ...limits,
    "REPORT_CHANGED",
    "EXPORT_EXPIRED",
    "IDEMPOTENCY_CONFLICT",
    "EXPORT_NOT_FOUND",
    "VALIDATION_ERROR",
    "PERIOD_TOO_LONG",
  ];
  async function fail(response: Response) {
    let code = "UNAVAILABLE";
    let requestId: string | undefined;
    try {
      const v: unknown = await response.json();
      if (object(v)) {
        if (typeof v.code === "string" && known.includes(v.code)) code = v.code;
        if (typeof v.requestId === "string" && productId.test(v.requestId))
          requestId = v.requestId;
      }
    } catch {}
    setError({ code, requestId });
  }
  async function create() {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      key.current ??= crypto.randomUUID();
      const response = await sessionFetch("/api/exports", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key.current,
        },
        body: JSON.stringify(criteria),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        await fail(response);
        return;
      }
      const v: unknown = await response.json();
      if (
        !object(v) ||
        v.ok !== true ||
        !validExportJob(v.job, criteria) ||
        typeof v.replayed !== "boolean"
      )
        throw new Error();
      setJob(v.job);
    } catch {
      setError({ code: "UNAVAILABLE" });
    } finally {
      setPending(false);
      lock.current = false;
    }
  }
  async function download() {
    if (lock.current || !job) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await sessionFetch(
        `/api/exports/${job.job_id}/download`,
        {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok) {
        await fail(response);
        return;
      }
      const bytes = await csvBytes(response, job.byte_size, job.sha256);
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: "text/csv; charset=utf-8" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = job.filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch {
      setError({ code: "UNAVAILABLE" });
    } finally {
      setPending(false);
      lock.current = false;
    }
  }
  const changed =
    job &&
    expected &&
    (["amount_yen", "sale_count", "quantity"] as const).some(
      (k) => job[k] !== expected[k],
    );
  return (
    <section className="export-control" aria-label="CSV出力">
      {!job ? (
        <button
          className="button secondary"
          type="button"
          onClick={create}
          disabled={pending}
        >
          {pending
            ? "CSVを作成中…"
            : error
              ? "同じ要求で再試行"
              : "CSVを作成して保存"}
        </button>
      ) : (
        <div className="export-result" role="status">
          <h3>CSVを保存しました</h3>
          <p id="export-filename">{job.filename}</p>
          <p id="export-result-summary">
            {job.row_count}明細・{job.sale_count}件・数量{job.quantity}・税込
            {new Intl.NumberFormat("ja-JP", {
              style: "currency",
              currency: "JPY",
            }).format(job.amount_yen)}
          </p>
          <p>
            対象期間：{job.criteria.start_date} 〜 {job.criteria.end_date}
          </p>
          <p>
            取得期限：
            {new Intl.DateTimeFormat("ja-JP", {
              timeZone: "Asia/Tokyo",
              dateStyle: "medium",
              timeStyle: "medium",
            }).format(new Date(job.expires_at))}
            （日本時間）
          </p>
          <p className="panel-footnote">
            生成した時点の明細です。その後の訂正・取消はこのファイルへ反映されません。
          </p>
          {changed && (
            <p role="alert">
              画面の集計取得後に売上が変更された可能性があります。CSVの出力結果を確認し、画面も再取得してください。
            </p>
          )}
          <div className="form-actions">
            <button
              className="button primary"
              type="button"
              onClick={download}
              disabled={pending}
            >
              {pending ? "処理中…" : "CSVをダウンロード"}
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={pending}
              onClick={() => {
                key.current = null;
                setJob(null);
                setError(null);
              }}
            >
              新しく出力する
            </button>
          </div>
        </div>
      )}
      {pending && <p role="status">完了までそのままお待ちください。</p>}
      {error && (
        <div className="export-error" role="alert">
          <p>
            {limits.includes(error.code)
              ? "CSVの上限を超えました。期間や商品を絞ってください。"
              : error.code === "EXPORT_EXPIRED"
                ? "CSVの取得期限が過ぎました。新しく出力してください。"
                : error.code === "IDEMPOTENCY_CONFLICT"
                  ? "要求キーが競合しました。条件を選び直してください。"
                  : "CSVの処理を確認できませんでした。作成の再試行では同じ要求キーを使います。"}
          </p>
          {error.requestId && (
            <p className="request-id">確認ID: {error.requestId}</p>
          )}
        </div>
      )}
    </section>
  );
}
