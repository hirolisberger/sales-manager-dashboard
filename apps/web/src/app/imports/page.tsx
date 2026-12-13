import type { Metadata } from "next";
import { ImportForm } from "@/components/import-form";
import { requireWebSession } from "@/lib/web-session";
export const metadata: Metadata = { title: "売上CSV取り込み" };
export default async function Imports() {
  await requireWebSession();
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SALES IMPORT</p>
          <h1>売上CSV取り込み</h1>
          <p className="page-description">
            ファイルを検証し、内容を確認してからまとめて登録します。
          </p>
        </div>
      </div>
      <section className="panel import-panel">
        <div className="panel-heading">
          <div>
            <h2>取込ファイル</h2>
            <p>
              UTF-8・64KiB以内・20明細／5売上まで。商品コードは先に登録してください。
            </p>
          </div>
        </div>
        <p>
          <a href="/sales-import-template.csv" download>
            取込テンプレートをダウンロード
          </a>
          （架空の商品 COFFEE／TEA）
        </p>
        <p className="panel-footnote">
          Day
          17の出力CSVとは列が異なります。同じ取込元売上ID・同じ内容は再登録しません。訂正・取消済みの売上も復活させません。
        </p>
        <ImportForm />
      </section>
    </>
  );
}
