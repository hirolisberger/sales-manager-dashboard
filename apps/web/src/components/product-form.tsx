"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import {
  type FieldErrors,
  object,
  type ProductCreate,
  type ProductPatch,
  type ProductSnapshot,
  parseProductForm,
  productId,
} from "@/lib/product-input";
import { sessionFetch } from "@/lib/session-fetch";

type Attempt = {
  key: string;
  body: ProductCreate | ProductPatch;
  etag?: string;
};
const messages: Record<string, string> = {
  PRODUCT_CODE_CONFLICT:
    "この商品コードは使われています。別のコードを入力してください。",
  VERSION_CONFLICT:
    "別の操作で商品が更新されました。最新の商品を読み直してから編集してください。",
  VERSION_LIMIT_EXCEEDED:
    "更新回数の上限に達しました。管理者へ確認してください。",
  PRODUCT_NOT_FOUND: "商品が見つかりません。一覧から確認してください。",
  IDEMPOTENCY_CONFLICT:
    "送信情報が一致しません。一覧で保存結果を確認してください。",
  VALIDATION_ERROR: "入力内容を確認してください。",
};
export function ProductForm({ snapshot }: { snapshot?: ProductSnapshot }) {
  const router = useRouter();
  const product = snapshot?.product;
  const [code, setCode] = useState(product?.code ?? "");
  const [name, setName] = useState(product?.name ?? "");
  const [price, setPrice] = useState(
    String(product?.default_unit_price_yen ?? ""),
  );
  const [active, setActive] = useState(product?.is_active ?? true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState("");
  const [requestId, setRequestId] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const inFlight = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const alert = useRef<HTMLDivElement>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || conflict) return;
    const parsed = parseProductForm(code, name, price, Boolean(product));
    if (!parsed.ok) {
      setErrors(parsed.errors);
      setNotice("入力内容を確認してください。");
      alert.current?.focus();
      return;
    }
    if (!attempt.current) {
      attempt.current = {
        key: crypto.randomUUID(),
        body: product
          ? {
              name,
              default_unit_price_yen: parsed.data.default_unit_price_yen,
              is_active: active,
            }
          : parsed.data,
        etag: snapshot?.etag,
      };
    }
    const operation = attempt.current;
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    setErrors({});
    setRequestId(undefined);
    try {
      const response = await sessionFetch(
        product ? `/api/products/${product.id}` : "/api/products",
        {
          method: product ? "PATCH" : "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.key,
            ...(operation.etag ? { "If-Match": operation.etag } : {}),
          },
          body: JSON.stringify(operation.body),
          signal: AbortSignal.timeout(10_000),
          cache: "no-store",
          redirect: "error",
        },
      );
      const result: unknown = await response.json();
      if (response.ok && object(result) && result.ok === true) {
        setNotice("保存しました。一覧を読み込みます。");
        router.push("/products?saved=1");
        router.refresh();
        return; // Keep controls locked until the new page is rendered.
      }
      if (object(result) && result.uncertain === false) {
        attempt.current = null;
        setUncertain(false);
        const errorCode = typeof result.code === "string" ? result.code : "";
        setConflict(
          errorCode === "VERSION_CONFLICT" ||
            errorCode === "PRODUCT_NOT_FOUND" ||
            errorCode === "IDEMPOTENCY_CONFLICT",
        );
        setNotice(
          messages[errorCode] ??
            "保存できませんでした。入力内容と接続を確認してください。",
        );
        if (
          typeof result.requestId === "string" &&
          productId.test(result.requestId)
        )
          setRequestId(result.requestId);
      } else {
        setUncertain(true);
        setNotice(
          "保存結果を確認できませんでした。入力を変えずに「同じ内容で再送」を押してください。",
        );
        if (
          object(result) &&
          typeof result.requestId === "string" &&
          productId.test(result.requestId)
        )
          setRequestId(result.requestId);
      }
    } catch {
      setUncertain(true);
      setNotice(
        "保存結果を確認できませんでした。入力を変えずに「同じ内容で再送」を押してください。",
      );
    }
    inFlight.current = false;
    setBusy(false);
    requestAnimationFrame(() => alert.current?.focus());
  }
  const locked = busy || uncertain || conflict;
  return (
    <form
      className="product-form"
      onSubmit={submit}
      noValidate
      aria-busy={busy}
    >
      <div
        ref={alert}
        tabIndex={-1}
        className={notice ? "form-notice" : "sr-only"}
        role="alert"
      >
        {notice}
        {requestId && <p className="request-id">確認ID: {requestId}</p>}
      </div>
      <fieldset disabled={locked}>
        <legend className="sr-only">商品情報</legend>
        <div className="field">
          <label htmlFor="code">
            商品コード <span>{product ? "変更できません" : "必須"}</span>
          </label>
          <input
            id="code"
            name="code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            readOnly={Boolean(product)}
            aria-invalid={Boolean(errors.code)}
            aria-describedby="code-help"
            autoComplete="off"
            spellCheck={false}
          />
          <p
            id="code-help"
            className={errors.code ? "field-error" : "field-help"}
          >
            {errors.code ??
              "大文字英数字で始まる1〜32文字。ハイフン・_も使えます。"}
          </p>
        </div>
        <div className="field">
          <label htmlFor="name">
            商品名 <span>必須</span>
          </label>
          <input
            id="name"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby="name-help"
          />
          <p
            id="name-help"
            className={errors.name ? "field-error" : "field-help"}
          >
            {errors.name ??
              "空白だけでない1〜100文字。前後の空白はそのまま保存します。"}
          </p>
        </div>
        <div className="field">
          <label htmlFor="price">
            税込標準単価（円） <span>必須</span>
          </label>
          <input
            id="price"
            name="price"
            inputMode="numeric"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            aria-invalid={Boolean(errors.price)}
            aria-describedby="price-help"
            autoComplete="off"
          />
          <p
            id="price-help"
            className={errors.price ? "field-error" : "field-help"}
          >
            {errors.price ??
              "0〜9,999,999円の整数。小数は丸めずエラーにします。"}
          </p>
        </div>
        {product && (
          <div className="field">
            <label htmlFor="active">利用状態</label>
            <select
              id="active"
              value={String(active)}
              onChange={(e) => setActive(e.target.value === "true")}
            >
              <option value="true">有効</option>
              <option value="false">無効</option>
            </select>
            <p className="field-help">
              無効にすると新しい売上で選べなくなります。過去の明細は残ります。
            </p>
          </div>
        )}
      </fieldset>
      {product && active !== product.is_active && (
        <p className="change-notice">
          {active
            ? "保存すると再び有効になります。"
            : "保存するとこの商品を無効にします。"}
        </p>
      )}
      {conflict && (
        <button
          type="button"
          className="button secondary"
          onClick={() => window.location.reload()}
        >
          最新の商品を読み直す
        </button>
      )}
      <div className="form-actions">
        <button
          type="submit"
          className="button primary"
          disabled={busy || conflict}
        >
          {busy
            ? "保存中…"
            : uncertain
              ? "同じ内容で再送"
              : product
                ? "変更を保存"
                : "商品を登録"}
        </button>
        {!uncertain && !busy && (
          <Link className="text-link" href="/products" prefetch={false}>
            一覧へ戻る
          </Link>
        )}
      </div>
      {uncertain && (
        <p className="field-help">
          この画面を開いたまま再送してください。再読込やタブを閉じる操作では再送情報を引き継ぎません。
        </p>
      )}
      <noscript>商品の登録・編集にはJavaScriptを有効にしてください。</noscript>
    </form>
  );
}
