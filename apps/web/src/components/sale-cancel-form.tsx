"use client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { object, productId } from "@/lib/product-input";
import { changeMatches } from "@/lib/sale-change";
import {
  isStoredSale,
  type SaleSnapshot,
  validReason,
} from "@/lib/sale-record";
import { sessionFetch } from "@/lib/session-fetch";
export function SaleCancelForm({ snapshot }: { snapshot: SaleSnapshot }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [notice, setNotice] = useState("");
  const [requestId, setRequestId] = useState<string>();
  const attempt = useRef<{ key: string; body: { reason: string } } | null>(
    null,
  );
  const inFlight = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready || inFlight.current || blocked) return;
    if (!confirmed || !validReason(reason)) {
      setNotice(
        "取消内容を確認し、空白だけでない理由を1〜500文字で入力してください。",
      );
      requestAnimationFrame(() => alert.current?.focus());
      return;
    }
    if (!attempt.current)
      attempt.current = { key: crypto.randomUUID(), body: { reason } };
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    setRequestId(undefined);
    const op = attempt.current;
    try {
      const r = await sessionFetch(`/api/sales/${snapshot.sale.id}/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": op.key,
          "If-Match": snapshot.etag,
        },
        body: JSON.stringify(op.body),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const value: unknown = await r.json();
      if (
        r.ok &&
        object(value) &&
        value.ok === true &&
        typeof value.replayed === "boolean" &&
        isStoredSale(value.sale) &&
        changeMatches(
          value.sale,
          snapshot.sale.id,
          snapshot.sale.version,
          op.body,
          true,
        )
      ) {
        window.location.assign(`/sales/${snapshot.sale.id}?saved=1`);
        return;
      }
      if (object(value) && value.uncertain === false) {
        attempt.current = null;
        setUncertain(false);
        const code = String(value.code);
        setBlocked(
          [
            "VERSION_CONFLICT",
            "SALE_CANCELLED",
            "IDEMPOTENCY_CONFLICT",
            "VERSION_LIMIT_EXCEEDED",
            "SALE_NOT_FOUND",
          ].includes(code),
        );
        setNotice(
          code === "VERSION_CONFLICT"
            ? "別の操作で売上が更新されました。最新の売上を読み直してください。"
            : code === "SALE_CANCELLED"
              ? "この売上は取消済みです。最新の売上を読み直してください。"
              : "取消できませんでした。入力と最新の売上を確認してください。",
        );
      } else {
        setUncertain(true);
        setNotice(
          "取消結果を確認できませんでした。同じ画面で「同じ内容で再送」を押してください。",
        );
      }
      if (
        object(value) &&
        typeof value.requestId === "string" &&
        productId.test(value.requestId)
      )
        setRequestId(value.requestId);
    } catch {
      setUncertain(true);
      setNotice(
        "取消結果を確認できませんでした。同じ画面で「同じ内容で再送」を押してください。",
      );
    }
    inFlight.current = false;
    setBusy(false);
    requestAnimationFrame(() => alert.current?.focus());
  }
  return (
    <form
      className="cancel-form panel"
      onSubmit={submit}
      noValidate
      aria-busy={busy}
    >
      <div
        ref={alert}
        role="alert"
        tabIndex={-1}
        className={notice ? "form-notice" : "sr-only"}
      >
        {notice}
        {requestId && <p className="request-id">確認ID: {requestId}</p>}
      </div>
      <fieldset disabled={!ready || busy || uncertain || blocked}>
        <legend className="sr-only">取消理由と確認</legend>
        <div className="field">
          <label htmlFor="cancel-reason">
            取消理由 <span>必須</span>
          </label>
          <textarea
            id="cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={4}
          />
          <p className="field-help">
            空白だけでない理由を1〜500文字で入力してください。
          </p>
        </div>
        <label className="cancel-confirm">
          <input
            id="cancel-confirm"
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          この売上を取り消すことを確認しました
        </label>
      </fieldset>
      <p className="field-help">
        取消後は復活・再訂正できません。明細と金額、操作理由は履歴に残ります。
      </p>
      {blocked && (
        <button
          className="button secondary"
          type="button"
          onClick={() => window.location.reload()}
        >
          最新の売上を読み直す
        </button>
      )}
      <button
        className="button danger"
        type="submit"
        disabled={!ready || busy || blocked}
      >
        {busy ? "取消中…" : uncertain ? "同じ内容で再送" : "売上を取り消す"}
      </button>
      {uncertain && (
        <p className="field-help">
          入力を固定しています。再読込やタブを閉じる操作では再送情報を引き継ぎません。
        </p>
      )}
      <noscript>取消にはJavaScriptを有効にしてください。</noscript>
    </form>
  );
}
