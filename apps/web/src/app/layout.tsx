import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { readWebSession } from "@/lib/web-session";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "ホーム | 売上管理", template: "%s | 売上管理" },
  description: "小規模店舗の商品と売上を管理するワークスペース。",
};

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  const session = await readWebSession();
  return (
    <html lang="ja">
      <body>
        <a className="skip-link" href="#main-content">
          本文へ移動
        </a>
        {session ? (
          <WorkspaceShell>{children}</WorkspaceShell>
        ) : (
          <main id="main-content" className="auth-main" tabIndex={-1}>
            {children}
          </main>
        )}
      </body>
    </html>
  );
}
