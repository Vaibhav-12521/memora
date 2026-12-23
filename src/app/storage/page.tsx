import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { getProviderStatus, type ProviderSetupState } from "@/server/storage/status";

const LABEL: Record<ProviderSetupState, { text: string; dot: string }> = {
  connected: { text: "Connected", dot: "bg-emerald-400" },
  unreachable: { text: "Configured, but not reachable", dot: "bg-red-400" },
  invalid: { text: "Invalid settings", dot: "bg-red-400" },
  "missing-secrets": { text: "Missing credentials", dot: "bg-amber-400" },
  "not-configured": { text: "Not configured", dot: "bg-stone-500" },
};

export const metadata: Metadata = { title: "Storage · Memora" };

export default function StoragePage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-20">
      <Link href="/" className="text-sm text-stone-500 transition-colors hover:text-stone-200">
        &larr; Memora
      </Link>
      <h1 className="mt-6 font-serif text-5xl leading-tight text-stone-50">Storage</h1>
      <p className="mt-5 max-w-xl text-stone-400">
        The clouds your originals live in. Checked live every time you open this page.
      </p>

      <Suspense fallback={<p className="mt-12 text-sm text-stone-500">Checking providers&hellip;</p>}>
        <ProviderStatus />
      </Suspense>

      <Suspense fallback={<p className="mt-8 text-sm text-stone-500">Checking database&hellip;</p>}>
        <DatabaseStatus />
      </Suspense>

      <p className="mt-10 text-sm text-stone-500">
        After editing <code className="text-stone-300">.env.local</code>, stop and restart{" "}
        <code className="text-stone-300">npm run dev</code>, then reload. For the full check, run{" "}
        <code className="text-stone-300">npm run test:live</code>.
      </p>
    </main>
  );
}

async function ProviderStatus() {
  await connection(); // check on every request, never at build time
  if (process.env.NODE_ENV === "production") {
    return <p className="mt-12 text-stone-400">Provider status is shown in development only until sign-in exists.</p>;
  }
  const rows = await getProviderStatus(process.env);
  return (
    <ul className="mt-12 divide-y divide-stone-800 border-y border-stone-800">
      {rows.map((r) => (
        <li key={r.id} className="py-6">
          <div className="flex items-baseline justify-between gap-4">
            <div>
              <h2 className="font-serif text-2xl text-stone-100">{r.name}</h2>
              <p className="text-sm text-stone-500">
                {r.id} · {r.role}
              </p>
            </div>
            <span className="flex items-center gap-2 text-sm text-stone-300">
              <span className={`h-2 w-2 rounded-full ${LABEL[r.state].dot}`} />
              {LABEL[r.state].text}
              {r.state === "connected" && r.latencyMs !== undefined ? ` · ${r.latencyMs} ms` : ""}
            </span>
          </div>
          {r.missing.length > 0 && (
            <p className="mt-3 text-sm leading-7 text-stone-400">
              Add to <code className="text-stone-200">.env.local</code>:{" "}
              {r.missing.map((m) => (
                <code key={m} className="mr-2 inline-block rounded bg-stone-900 px-1.5 py-0.5 text-xs text-amber-200">
                  {m}
                </code>
              ))}
            </p>
          )}
          {r.detail && r.state !== "connected" && (
            <p className="mt-3 break-words font-mono text-xs text-red-300/80">{r.detail}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

async function DatabaseStatus() {
  await connection();
  if (process.env.NODE_ENV === "production") return null;
  let ok = false;
  let detail = "";
  try {
    const { data, error } = await createAdminClient().from("storage_providers").select("id");
    if (error) detail = error.message;
    else {
      ok = true;
      detail = `${data.length} storage providers registered`;
    }
  } catch (e) {
    detail = e instanceof Error ? e.message : "not reachable";
  }
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-stone-800 py-6">
      <div>
        <h2 className="font-serif text-2xl text-stone-100">Database</h2>
        <p className="text-sm text-stone-500">Supabase · {ok ? detail : "not connected"}</p>
        {!ok && <p className="mt-3 break-words font-mono text-xs text-red-300/80">{detail}</p>}
      </div>
      <span className="flex items-center gap-2 text-sm text-stone-300">
        <span className={`h-2 w-2 rounded-full ${ok ? "bg-emerald-400" : "bg-red-400"}`} />
        {ok ? "Connected" : "Not connected"}
      </span>
    </div>
  );
}
