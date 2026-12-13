import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { readWebSession } from "@/lib/web-session";
export const metadata: Metadata = { title: "ログイン" };
export default async function Login() {
  if (await readWebSession()) redirect("/");
  return (
    <section className="panel login-panel">
      <p className="eyebrow">SALES MANAGER</p>
      <h1>管理者ログイン</h1>
      <p>店舗の管理者アカウントでログインしてください。</p>
      <LoginForm />
    </section>
  );
}
