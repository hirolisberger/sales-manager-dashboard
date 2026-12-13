import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { ConnectionError } from "@/components/connection-error";
import { SaleForm } from "@/components/sale-form";
import { ApiError } from "@/lib/api-client";
import { createProductClient } from "@/lib/product-client";
import { CatalogError, readSaleCatalog } from "@/lib/sale-catalog";
import { japanDate } from "@/lib/sale-input";
import { authenticatedFetch, requireWebSession } from "@/lib/web-session";

export const metadata: Metadata = { title: "売上登録" };
export default async function NewSale() {
  await requireWebSession();
  await connection();
  const fetcher = await authenticatedFetch();
  const deadline = Date.now() + 10_000;
  let content: ReactNode;
  try {
    const products = await readSaleCatalog((cursor) => {
      const remaining = deadline - Date.now();
      if (remaining < 1) throw new CatalogError();
      return createProductClient(
        process.env.API_BASE_URL,
        fetcher,
        Math.min(5000, remaining),
      ).listActiveOptions(cursor);
    });
    content = products.length ? (
      <SaleForm products={products} today={japanDate()} />
    ) : (
      <div className="empty-state">
        <h2>登録に使える商品がありません</h2>
        <p>有効な商品を登録してから売上を入力してください。</p>
        <Link className="button primary" href="/products/new" prefetch={false}>
          商品を登録する
        </Link>
      </div>
    );
  } catch (error) {
    if (error instanceof ApiError)
      content = <ConnectionError requestId={error.requestId} />;
    else if (error instanceof CatalogError)
      content = (
        <div className="empty-state">
          <h2>商品候補をすべて取得できませんでした</h2>
          <p>
            有効商品は1,000件まで対応しています。商品数を確認するか、ページを読み直してください。
          </p>
          <Link className="text-link" href="/products" prefetch={false}>
            商品管理へ
          </Link>
        </div>
      );
    else throw error;
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">NEW SALE</p>
          <h1>売上登録</h1>
          <p className="page-description">
            計上日と販売した商品を入力します。金額は税込です。
          </p>
        </div>
      </div>
      {content}
    </>
  );
}
