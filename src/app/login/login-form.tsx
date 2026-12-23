"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

/** Only same-site paths, never "//evil.com" or "https://…". */
function safeNext(raw: string | null) {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\") ? raw : "/dashboard";
}

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setState("sending");
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext(new URLSearchParams(window.location.search).get("next")))}`,
      },
    });
    if (error) {
      setError(error.message);
      setState("idle");
    } else {
      setState("sent");
    }
  }

  if (state === "sent") {
    return (
      <div className="mt-10 rounded-lg border border-stone-800 p-5">
        <p className="text-stone-100">Check your inbox.</p>
        <p className="mt-2 text-sm text-stone-400">
          We sent a sign-in link to <span className="text-stone-200">{email}</span>. Open it in this browser.
          It can take a minute; check spam too.
        </p>
        <button onClick={() => setState("idle")} className="mt-4 text-sm text-stone-500 hover:text-stone-200">
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-10 flex flex-col gap-4">
      <label className="text-sm text-stone-400" htmlFor="email">
        Email
      </label>
      <input
        id="email"
        type="email"
        required
        autoComplete="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="rounded-md border border-stone-700 bg-stone-900 px-4 py-3 text-stone-100 outline-none focus:border-stone-400"
        placeholder="you@example.com"
      />
      <button
        type="submit"
        disabled={state === "sending"}
        className="rounded-md bg-stone-100 px-4 py-3 font-medium text-stone-950 transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {state === "sending" ? "Sending…" : "Email me a sign-in link"}
      </button>
      {error && <p className="text-sm text-red-300">{error}</p>}
    </form>
  );
}
