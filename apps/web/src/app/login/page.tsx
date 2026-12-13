import type { Metadata } from "next";
import { LoginForm } from "@/components/login-form";
export const metadata: Metadata = { title: "ログイン" };
export default function Login() {
  return (
    <section className="panel login-panel">
      <p className="eyebrow">SALES MANAGER</p>
      <h1>管理者ログイン</h1>
      <p>店舗の管理者アカウントでログインしてください。</p>
      <LoginForm />
    </section>
  );
}
