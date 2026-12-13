"use client";
import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { object, type Product, productId } from "@/lib/product-input";
import {
  changeMatches,
  correctionForm,
  type EditLine,
  type SaleCorrection,
} from "@/lib/sale-change";
import {
  MAX_SALE_AMOUNT,
  parseSaleForm,
  registeredSale,
  type Sale,
  type SaleCreate,
  type SaleDraftLine,
  type SaleErrors,
  salePreview,
} from "@/lib/sale-input";
import { isStoredSale, type SaleSnapshot } from "@/lib/sale-record";
import { sessionFetch } from "@/lib/session-fetch";

const yen = new Intl.NumberFormat("ja-JP", {
  style: "currency",
  currency: "JPY",
});
const blank = (key: number): SaleDraftLine => ({
  key,
  productId: "",
  price: "",
  quantity: "1",
});
const messages: Record<string, string> = {
  PRODUCT_INACTIVE:
    "選択した商品が無効になりました。商品候補を更新して入力し直してください。",
  PRODUCT_NOT_FOUND:
    "選択した商品が見つかりません。商品候補を更新して入力し直してください。",
  PRODUCT_CHANGED:
    "商品の情報が更新されました。商品候補を更新し、名称と実売単価を確認してください。",
  IDEMPOTENCY_CONFLICT:
    "送信情報が一致しません。登録結果を確認するため管理者へ連絡してください。",
  FUTURE_SALE_DATE: "計上日は日本時間の本日以前にしてください。",
  VERSION_CONFLICT:
    "別の操作で売上が更新されました。最新の売上を読み直してください。",
  SALE_CANCELLED: "この売上は取消済みです。最新の売上を読み直してください。",
  VERSION_LIMIT_EXCEEDED:
    "売上の版数が上限に達しました。管理者へ連絡してください。",
  SALE_NOT_FOUND: "売上が見つかりません。",
  AMOUNT_LIMIT_EXCEEDED: "売上合計は9,999,999,999円以下にしてください。",
  VALIDATION_ERROR: "入力内容を確認してください。",
};
export function SaleForm({
  products,
  today,
  snapshot,
}: {
  products: Product[];
  today: string;
  snapshot?: SaleSnapshot;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [date, setDate] = useState(snapshot?.sale.sale_date ?? today);
  const [lines, setLines] = useState<EditLine[]>(
    snapshot
      ? snapshot.sale.lines.map((line, i) => ({
          key: i + 1,
          lineId: line.line_id,
          productId: line.product_id,
          price: String(line.unit_price_yen),
          quantity: String(line.quantity),
        }))
      : [blank(1)],
  );
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string>();
  const nextKey = useRef(lines.length + 1);
  const [errors, setErrors] = useState<SaleErrors>({ fields: {} });
  const [notice, setNotice] = useState("");
  const [requestId, setRequestId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [reloadProducts, setReloadProducts] = useState(false);
  const [result, setResult] = useState<{ sale: Sale; replayed: boolean }>();
  const attempt = useRef<{
    key: string;
    body: SaleCreate | SaleCorrection;
  } | null>(null);
  const inFlight = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  const preview = salePreview(lines);
  const locked = !ready || busy || uncertain || blocked;
  function change(key: number, values: Partial<SaleDraftLine>) {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...values } : line)),
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || inFlight.current || blocked) return;
    const parsed = snapshot
      ? correctionForm(
          date,
          lines,
          today,
          new Set(products.map((p) => p.id)),
          snapshot,
          reason,
        )
      : parseSaleForm(date, lines, today, new Set(products.map((p) => p.id)));
    if (!parsed.ok) {
      setErrors(parsed.errors);
      setReasonError(
        "reason" in parsed && typeof parsed.reason === "string"
          ? parsed.reason
          : undefined,
      );
      setNotice("入力内容を確認してください。");
      requestAnimationFrame(() => alert.current?.focus());
      return;
    }
    if (!attempt.current)
      attempt.current = { key: crypto.randomUUID(), body: parsed.body };
    const operation = attempt.current;
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    setErrors({ fields: {} });
    setReasonError(undefined);
    setRequestId(undefined);
    setReloadProducts(false);
    try {
      const response = await sessionFetch(
        snapshot ? `/api/sales/${snapshot.sale.id}` : "/api/sales",
        {
          method: snapshot ? "PATCH" : "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.key,
            ...(snapshot ? { "If-Match": snapshot.etag } : {}),
          },
          body: JSON.stringify(operation.body),
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        },
      );
      const value: unknown = await response.json();
      if (
        snapshot &&
        response.ok &&
        object(value) &&
        value.ok === true &&
        typeof value.replayed === "boolean" &&
        isStoredSale(value.sale) &&
        changeMatches(
          value.sale,
          snapshot.sale.id,
          snapshot.sale.version,
          operation.body as SaleCorrection,
          false,
        )
      ) {
        window.location.assign(`/sales/${snapshot.sale.id}?saved=1`);
        return;
      }
      if (
        !snapshot &&
        response.ok &&
        object(value) &&
        value.ok === true &&
        typeof value.replayed === "boolean" &&
        registeredSale(value.sale, operation.body)
      ) {
        setResult({ sale: value.sale, replayed: value.replayed });
        return;
      }
      if (object(value) && value.uncertain === false) {
        const code = typeof value.code === "string" ? value.code : "";
        attempt.current = null;
        setUncertain(false);
        setBlocked(
          [
            "IDEMPOTENCY_CONFLICT",
            "VERSION_CONFLICT",
            "SALE_CANCELLED",
            "VERSION_LIMIT_EXCEEDED",
            "SALE_NOT_FOUND",
          ].includes(code),
        );
        setReloadProducts(
          ["PRODUCT_INACTIVE", "PRODUCT_NOT_FOUND", "PRODUCT_CHANGED"].includes(
            code,
          ),
        );
        setNotice(
          messages[code] ??
            "売上を登録できませんでした。入力と接続を確認してください。",
        );
      } else {
        setUncertain(true);
        setNotice(
          "登録結果を確認できませんでした。画面を開いたまま「同じ内容で再送」を押してください。",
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
        "登録結果を確認できませんでした。画面を開いたまま「同じ内容で再送」を押してください。",
      );
    }
    inFlight.current = false;
    setBusy(false);
    requestAnimationFrame(() => alert.current?.focus());
  }
  if (result)
    return (
      <section
        className="panel sale-result"
        aria-labelledby="sale-result-title"
      >
        <div className="panel-heading">
          <div>
            <p className="eyebrow">REGISTERED</p>
            <h2 id="sale-result-title">売上を登録しました</h2>
            <p>
              {result.replayed
                ? "この送信内容は登録済みでした。保存済みの結果を表示しています。"
                : "入力した売上の保存が完了しました。"}
            </p>
          </div>
        </div>
        <dl className="sale-meta">
          <div>
            <dt>売上ID</dt>
            <dd id="saved-sale-id">{result.sale.id}</dd>
          </div>
          <div>
            <dt>計上日</dt>
            <dd>{result.sale.sale_date}</dd>
          </div>
        </dl>
        <div className="table-scroll">
          <table>
            <caption className="sr-only">登録した売上明細</caption>
            <thead>
              <tr>
                <th scope="col">商品</th>
                <th scope="col">税込単価</th>
                <th scope="col">数量</th>
                <th scope="col">明細金額</th>
              </tr>
            </thead>
            <tbody>
              {result.sale.lines.map((line) => (
                <tr key={line.line_id}>
                  <th scope="row">
                    {line.product_name}
                    <small className="saved-product-code">
                      {line.product_code}
                    </small>
                  </th>
                  <td>{yen.format(line.unit_price_yen)}</td>
                  <td>{line.quantity}</td>
                  <td>{yen.format(line.line_amount_yen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="sale-total">
          <span>登録金額（税込）</span>
          <strong id="saved-sale-total">
            {yen.format(result.sale.total_amount_yen)}
          </strong>
        </div>
        <p className="panel-footnote">
          登録時点の明細を表示しています。最新の状態は売上詳細で確認できます。
        </p>
        <div className="form-actions">
          <Link
            className="button secondary"
            href={`/sales/${result.sale.id}`}
            prefetch={false}
          >
            売上詳細へ
          </Link>
          <a className="button primary" href="/sales/new">
            続けて売上を登録
          </a>
          <Link className="text-link" href="/" prefetch={false}>
            ホームへ
          </Link>
        </div>
      </section>
    );
  return (
    <form className="sale-form" onSubmit={submit} noValidate aria-busy={busy}>
      <div
        ref={alert}
        tabIndex={-1}
        role="alert"
        className={notice ? "form-notice" : "sr-only"}
      >
        {notice}
        {requestId && <p className="request-id">確認ID: {requestId}</p>}
      </div>
      <fieldset disabled={locked}>
        <legend className="sr-only">売上情報</legend>
        <section className="panel sale-date-panel">
          <div className="field">
            <label htmlFor="sale-date">
              計上日 <span>必須</span>
            </label>
            <input
              id="sale-date"
              name="sale_date"
              type="date"
              value={date}
              max={today}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={Boolean(errors.date)}
              aria-describedby="sale-date-help"
            />
            <p
              id="sale-date-help"
              className={errors.date ? "field-error" : "field-help"}
            >
              {errors.date ??
                `日本時間の取引日を入力します。本日は${today}です。過去日の登録もできます。`}
            </p>
          </div>
        </section>
        <div className="sale-lines-heading">
          <h2>売上明細</h2>
          <span className="line-count">{lines.length} / 50件</span>
        </div>
        {lines.map((line, index) => {
          const fields = errors.fields[line.key] ?? {};
          const id = `sale-line-${line.key}`;
          const original = snapshot?.sale.lines.find(
            (item) => item.line_id === line.lineId,
          );
          return (
            <section
              className="panel sale-line"
              key={line.key}
              aria-labelledby={`${id}-title`}
            >
              <div className="sale-line-heading">
                <h3 id={`${id}-title`}>明細 {index + 1}</h3>
                <button
                  type="button"
                  className="remove-line"
                  disabled={lines.length === 1}
                  onClick={() =>
                    setLines((current) =>
                      current.filter((item) => item.key !== line.key),
                    )
                  }
                  aria-label={`明細${index + 1}を削除`}
                >
                  削除
                </button>
              </div>
              <div className="field">
                <label htmlFor={`${id}-product`}>
                  商品 <span>必須</span>
                </label>
                <select
                  id={`${id}-product`}
                  value={line.productId}
                  aria-invalid={Boolean(fields.product)}
                  aria-describedby={`${id}-product-help`}
                  onChange={(e) => {
                    const product = products.find(
                      (item) => item.id === e.target.value,
                    );
                    change(line.key, {
                      productId: e.target.value,
                      price: product
                        ? String(product.default_unit_price_yen)
                        : "",
                    });
                  }}
                >
                  <option value="">商品を選択してください</option>
                  {original &&
                    !products.some((p) => p.id === original.product_id) && (
                      <option value={original.product_id}>
                        {original.product_name} / {original.product_code}
                        （保存済み明細）
                      </option>
                    )}
                  {products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name} / {product.code}
                    </option>
                  ))}
                </select>
                <p
                  id={`${id}-product-help`}
                  className={fields.product ? "field-error" : "field-help"}
                >
                  {fields.product ??
                    "有効な商品を表示しています。同じ商品を複数明細に指定することもできます。"}
                </p>
              </div>
              {original && (
                <p className="field-help">
                  保存時の商品：{original.product_name} /{" "}
                  {original.product_code}
                  。同じ商品を選んだ明細は保存時の名称・コードを保持します。
                </p>
              )}
              <div className="sale-numbers">
                <div className="field">
                  <label htmlFor={`${id}-price`}>
                    税込実売単価（円） <span>必須</span>
                  </label>
                  <input
                    id={`${id}-price`}
                    value={line.price}
                    inputMode="numeric"
                    onChange={(e) =>
                      change(line.key, { price: e.target.value })
                    }
                    aria-invalid={Boolean(fields.price)}
                    aria-describedby={`${id}-price-help`}
                  />
                  <p
                    id={`${id}-price-help`}
                    className={fields.price ? "field-error" : "field-help"}
                  >
                    {fields.price ??
                      "0〜9,999,999円の整数。標準単価から変更できます。"}
                  </p>
                </div>
                <div className="field">
                  <label htmlFor={`${id}-quantity`}>
                    数量 <span>必須</span>
                  </label>
                  <input
                    id={`${id}-quantity`}
                    value={line.quantity}
                    inputMode="numeric"
                    onChange={(e) =>
                      change(line.key, { quantity: e.target.value })
                    }
                    aria-invalid={Boolean(fields.quantity)}
                    aria-describedby={`${id}-quantity-help`}
                  />
                  <p
                    id={`${id}-quantity-help`}
                    className={fields.quantity ? "field-error" : "field-help"}
                  >
                    {fields.quantity ??
                      "1〜9,999の整数。小数は入力できません。"}
                  </p>
                </div>
              </div>
              <div className="line-subtotal">
                <span>明細金額</span>
                <strong>
                  {preview.amounts[index] === null
                    ? "入力後に表示"
                    : yen.format(preview.amounts[index])}
                </strong>
              </div>
            </section>
          );
        })}
        <button
          type="button"
          className="button secondary add-line"
          disabled={lines.length >= 50}
          onClick={() => {
            const key = nextKey.current++;
            setLines((current) => [...current, blank(key)]);
          }}
        >
          ＋ 明細を追加
        </button>
        {snapshot && (
          <section className="panel sale-reason-panel">
            <div className="field">
              <label htmlFor="change-reason">
                訂正理由 <span>必須</span>
              </label>
              <textarea
                id="change-reason"
                value={reason}
                rows={4}
                onChange={(e) => setReason(e.target.value)}
                aria-invalid={Boolean(reasonError)}
                aria-describedby="change-reason-help"
              />
              <p
                id="change-reason-help"
                className={reasonError ? "field-error" : "field-help"}
              >
                {reasonError ?? "空白だけでない理由を1〜500文字で入力します。"}
              </p>
            </div>
          </section>
        )}
      </fieldset>
      <div className="panel sale-summary">
        <div className="sale-total" aria-live="polite">
          <span>入力中の合計（税込）</span>
          <strong id="sale-preview-total">
            {preview.total === null
              ? "入力後に表示"
              : yen.format(preview.total)}
          </strong>
        </div>
        <p
          className={
            errors.amount ||
            (preview.total !== null && preview.total > MAX_SALE_AMOUNT)
              ? "field-error"
              : "field-help"
          }
        >
          {errors.amount ??
            (preview.total !== null && preview.total > MAX_SALE_AMOUNT
              ? "売上合計は9,999,999,999円以下にしてください。"
              : "税込単価×数量の合計です。保存時に金額を再計算して確定します。")}
        </p>
        {errors.lines && <p className="field-error">{errors.lines}</p>}
        {reloadProducts && (
          <>
            <p className="field-help">
              商品候補の更新では、入力中の明細をクリアします。
            </p>
            <button
              type="button"
              className="button secondary"
              onClick={() => window.location.reload()}
            >
              商品候補を更新して入力し直す
            </button>
          </>
        )}
        {blocked && snapshot && (
          <button
            type="button"
            className="button secondary"
            onClick={() => window.location.reload()}
          >
            最新の売上を読み直す
          </button>
        )}
        <div className="form-actions">
          <button
            type="submit"
            className="button primary"
            disabled={!ready || busy || blocked}
          >
            {!ready
              ? "準備中…"
              : busy
                ? "登録中…"
                : uncertain
                  ? "同じ内容で再送"
                  : snapshot
                    ? "訂正を保存"
                    : "売上を登録"}
          </button>
        </div>
        {uncertain && (
          <p className="field-help">
            同じ画面で再送してください。再読込やタブを閉じる操作では再送情報を引き継ぎません。
          </p>
        )}
      </div>
      <noscript>売上登録にはJavaScriptを有効にしてください。</noscript>
    </form>
  );
}
