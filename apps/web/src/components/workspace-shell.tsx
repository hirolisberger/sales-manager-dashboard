"use client";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { LogoutButton } from "@/components/logout-button";
import { Navigation } from "@/components/navigation";

/** Presentation only; server pages and API routes enforce authentication. */
export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/login") {
    return (
      <main id="main-content" className="auth-main" tabIndex={-1}>
        {children}
      </main>
    );
  }
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true">
            S
          </span>
          <div>
            <strong>売上管理</strong>
            <span>Sales Manager</span>
          </div>
        </div>
        <Navigation />
        <div className="sidebar-note">
          <span className="local-dot" aria-hidden="true" />
          ローカル確認用
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span>店舗ワークスペース</span>
          <div className="session-controls">
            <span className="environment-badge">ローカル開発</span>
            <LogoutButton />
          </div>
        </header>
        <main id="main-content" tabIndex={-1}>
          {children}
        </main>
        <footer>
          Sales Manager Dashboard
          <span>商品と売上を、ひとつの場所に。</span>
        </footer>
      </div>
    </div>
  );
}
