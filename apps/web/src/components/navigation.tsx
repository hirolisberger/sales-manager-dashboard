"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function Navigation() {
  const pathname = usePathname();
  return (
    <nav aria-label="メインナビゲーション">
      <p className="nav-label">ワークスペース</p>
      <ul className="nav-list">
        {[
          { href: "/", label: "ホーム", mark: "01" },
          { href: "/products", label: "商品管理", mark: "02" },
          { href: "/sales/new", label: "売上登録", mark: "03" },
          { href: "/sales", label: "売上検索", mark: "04" },
          { href: "/dashboard", label: "売上集計", mark: "05" },
          { href: "/exports", label: "CSV出力", mark: "06" },
          { href: "/imports", label: "CSV取り込み", mark: "07" },
          { href: "/connection", label: "接続確認", mark: "08" },
        ].map(({ href, label, mark }) => (
          <li key={href}>
            <Link
              href={href}
              prefetch={false}
              aria-current={
                pathname === href ||
                (href === "/products" && pathname.startsWith(`${href}/`)) ||
                (href === "/sales" &&
                  pathname.startsWith("/sales/") &&
                  pathname !== "/sales/new")
                  ? "page"
                  : undefined
              }
            >
              <span className="nav-mark" aria-hidden="true">
                {mark}
              </span>
              {label}
            </Link>
          </li>
        ))}
      </ul>
      <p className="nav-label upcoming-label">これから使える機能</p>
      <ul className="upcoming-list">
        {["ログイン"].map((label) => (
          <li key={label}>
            <span>{label}</span>
            <span className="upcoming-tag">準備中</span>
          </li>
        ))}
      </ul>
    </nav>
  );
}
