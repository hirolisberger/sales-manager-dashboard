"use client";
import { useRef, useState } from "react";
import { object, productId } from "@/lib/product-input";
export function LoginForm() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const locked = useRef(false);
  return (
    <form
      className="login-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (locked.current) return;
        locked.current = true;
        setBusy(true);
        setError("");
        const form = e.currentTarget,
          data = new FormData(form);
        try {
          const r = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              username: data.get("username"),
              password: data.get("password"),
            }),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(15000),
          });
          const value: unknown = await r.json();
          if (!r.ok || !object(value) || value.ok !== true) {
            const id =
              object(value) &&
              typeof value.requestId === "string" &&
              productId.test(value.requestId)
                ? ` 確認ID: ${value.requestId}`
                : "";
            setError(
              (r.status === 401
                ? "ユーザー名またはパスワードを確認してください。"
                : r.status === 403
                  ? "この店舗の管理者として操作する権限がありません。"
                  : r.status === 429
                    ? "試行回数が多いため、しばらく待ってから再試行してください。"
                    : "ログインを確認できませんでした。接続・設定を確認してください。") +
                id,
            );
            return;
          }
          form.reset();
          window.location.assign("/");
        } catch {
          setError("ログインを確認できませんでした。接続を確認してください。");
        } finally {
          locked.current = false;
          setBusy(false);
        }
      }}
    >
      <div className="field">
        <label htmlFor="login-username">ユーザー名</label>
        <input
          id="login-username"
          name="username"
          autoComplete="username"
          required
          maxLength={128}
          disabled={busy}
        />
      </div>
      <div className="field">
        <label htmlFor="login-password">パスワード</label>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={256}
          disabled={busy}
        />
      </div>
      {error && (
        <p role="alert" className="error-feedback">
          {error}
        </p>
      )}
      <button type="submit" className="button primary" disabled={busy}>
        {busy ? "確認中…" : "ログイン"}
      </button>
    </form>
  );
}
