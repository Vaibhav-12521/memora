import type { Metadata } from "next";
import Link from "next/link";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · Memora" };

export default function LoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-20">
      <Link href="/" className="font-serif text-xl text-stone-100">
        Memora
      </Link>
      <h1 className="mt-10 font-serif text-4xl text-stone-50">Sign in</h1>
      <p className="mt-3 text-stone-400">We&rsquo;ll email you a sign-in link. No password needed.</p>
      <LoginForm />
    </main>
  );
}
