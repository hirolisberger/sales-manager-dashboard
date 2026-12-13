"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { importCodes } from "@/lib/import-client";
import {
  type ImportPreview,
  type ImportResult,
  importFile,
  validImportResult,
  validPreview,
} from "@/lib/import-input";
import { object, productId } from "@/lib/product-input";
import { sessionFetch } from "@/lib/session-fetch";

const yen = (value: number) => `${value.toLocaleString("ja-JP")}円`;
type Pending = {
  key: string;
  body: { csv_text: string; preview_hash: string };
};
export function ImportForm() {
  const [text, setText] = useState<string>();
  const [preview, setPreview] = useState<ImportPreview>();
  const [result, setResult] = useState<ImportResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const pending = useRef<Pending | undefined>(undefined);
  const locked = useRef(false);
  async function choose(file: File | undefined) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setPreview(undefined);
    setResult(undefined);
    setError("");
    setRetry(false);
    pending.current = undefined;
    setText(undefined);
    try {
      if (file) setText(await importFile(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : "ファイルを確認してください。");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function submit(commit: boolean) {
    if (locked.current || !text) return;
    if (commit && (!preview?.valid || !preview.preview_hash)) return;
    locked.current = true;
    setBusy(true);
    setError("");
    if (!commit) {
      pending.current = undefined;
      setPreview(undefined);
      setResult(undefined);
      setRetry(false);
    }
    const attempt = commit
      ? (pending.current ?? {
          key: crypto.randomUUID(),
          body: {
            csv_text: text,
            preview_hash: preview?.preview_hash as string,
          },
        })
      : undefined;
    if (attempt) pending.current = attempt;
    let knownRejection = false;
    try {
      const response = await sessionFetch(
        commit ? "/api/imports" : "/api/imports/preview",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(attempt ? { "Idempotency-Key": attempt.key } : {}),
          },
          body: JSON.stringify(attempt?.body ?? { csv_text: text }),
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        },
      );
      const data: unknown = await response.json();
      if (!response.ok) {
        knownRejection = object(data) && data.uncertain === false;
        const code =
          object(data) &&
          typeof data.code === "string" &&
          importCodes.has(data.code)
            ? data.code
            : "UNAVAILABLE";
        const id =
          object(data) &&
          typeof data.requestId === "string" &&
          productId.test(data.requestId)
            ? ` 確認ID: ${data.requestId}`
            : "";
        throw new Error(
          (code === "PREVIEW_CHANGED"
            ? "商品や登録済み情報が変わりました。もう一度CSVを検証してください。"
            : code === "CSV_INVALID"
              ? "CSVの内容を確認し、もう一度検証してください。"
              : code === "IDEMPOTENCY_CONFLICT"
                ? "要求キーを確認できません。もう一度検証してください。"
                : "処理を確認できませんでした。接続を確認してください。") + id,
        );
      }
      if (
        !object(data) ||
        data.ok !== true ||
        (commit
          ? !validImportResult(data.value) ||
            typeof data.replayed !== "boolean" ||
            data.value.source_sha256 !== preview?.source_sha256
          : !validPreview(data.value))
      )
        throw new Error("応答を確認できませんでした。");
      if (commit) {
        setResult(data.value as ImportResult);
        setRetry(false);
        pending.current = undefined;
      } else setPreview(data.value as ImportPreview);
    } catch (e) {
      setError(e instanceof Error ? e.message : "処理を確認できませんでした。");
      if (commit && !knownRejection) {
        setRetry(true);
      } else {
        pending.current = undefined;
        setRetry(false);
        if (commit) setPreview(undefined);
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="import-form">
      <div className="field">
        <label htmlFor="import-file">売上CSVファイル</label>
        <input
          id="import-file"
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(e) => void choose(e.target.files?.[0])}
          aria-describedby="import-format"
        />
      </div>
      <p id="import-format" className="panel-footnote">
        列: external_sale_id, sale_date, product_code, unit_price_yen,
        quantity。税込単価・数量は半角整数です。IDは半角英数字・ハイフン・下線を使います。
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="button secondary"
          disabled={busy || !text}
          onClick={() => void submit(false)}
        >
          CSVを検証
        </button>
      </div>
      {busy && <p role="status">処理中です…</p>}
      {error && (
        <div role="alert" className="error-feedback">
          <p>{error}</p>
          {retry && (
            <p>
              登録結果が不明です。「同じ内容で再試行」は同じ要求キーと内容を送ります。取込元売上IDを変更しないでください。
            </p>
          )}
        </div>
      )}
      {preview && !result && (
        <section className="import-preview" aria-label="検証結果">
          <h2>検証結果</h2>
          {preview.valid ? (
            <>
              <p>
                新規 {preview.created_sale_count}売上 ／ 登録済み{" "}
                {preview.duplicate_sale_count}売上 ／ {preview.row_count}明細
              </p>
              <p className="import-amount">
                新規分: {yen(preview.amount_yen)} ／ 数量 {preview.quantity}
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>取込元売上ID</th>
                      <th>計上日</th>
                      <th>明細数</th>
                      <th>税込金額</th>
                      <th>予定</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.groups.map((g) => (
                      <tr key={g.external_sale_id}>
                        <td>{g.external_sale_id}</td>
                        <td>{g.sale_date}</td>
                        <td>{g.row_count}</td>
                        <td>{yen(g.amount_yen)}</td>
                        <td>
                          {g.is_duplicate ? "登録済み・追加なし" : "新規登録"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                内容を確認して登録してください。エラーがあれば新規分は一件も保存しません。
              </p>
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() => void submit(true)}
              >
                {retry ? "同じ内容で再試行" : "確認して一括登録"}
              </button>
            </>
          ) : (
            <>
              <p>
                入力エラーがあります。ファイルを修正して選び直してください。まだ登録していません。
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>行</th>
                      <th>列</th>
                      <th>内容</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.errors.map((e) => (
                      <tr key={`${e.row}-${e.column}-${e.code}`}>
                        <td>{e.row}</td>
                        <td>{e.column}</td>
                        <td>{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.errors_truncated && (
                <p>エラーは先頭50件のみ表示しています。</p>
              )}
              <p className="panel-footnote">
                ヘッダーを1行目としたCSVのレコード番号です。引用符内の改行は行数に数えません。
              </p>
            </>
          )}
        </section>
      )}
      {result && (
        <section className="import-result" role="status">
          <h2>取り込み完了</h2>
          <p>
            新規 {result.created_sale_count}売上 ／ 登録済み{" "}
            {result.duplicate_sale_count}売上
          </p>
          <p>
            新規分: {yen(result.amount_yen)} ／ 数量 {result.quantity}
          </p>
          <ul>
            {result.items.map((i) => (
              <li key={i.external_sale_id}>
                {i.external_sale_id}:{" "}
                {i.status === "created" ? "登録" : "追加なし"}{" "}
                <Link href={`/sales/${i.sale_id}`} prefetch={false}>
                  売上詳細
                </Link>
              </li>
            ))}
          </ul>
          <p className="panel-footnote">
            同じCSVを検証・登録し直しても同じIDの売上は増えません。
          </p>
        </section>
      )}
    </div>
  );
}
