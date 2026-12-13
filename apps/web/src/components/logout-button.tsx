"use client";
import { useState } from "react";
export function LogoutButton() {
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  return (
    <>
      <button
        className="button secondary"
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setFailed(false);
          try {
            const r = await fetch("/api/auth/logout", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
              cache: "no-store",
              signal: AbortSignal.timeout(5000),
            });
            if (!r.ok) throw new Error();
            window.location.assign("/login");
          } catch {
            setFailed(true);
            setBusy(false);
          }
        }}
      >
        ログアウト
      </button>
      {failed && (
        <span role="alert">
          ログアウトを確認できませんでした。再試行してください。
        </span>
      )}
    </>
  );
}
