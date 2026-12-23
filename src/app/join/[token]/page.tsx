import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getUser } from "@/server/auth";
import { isTokenShaped, tokenHash } from "@/server/trips";

export const metadata: Metadata = { title: "Join a trip · Memora" };

export default function JoinPage(props: PageProps<"/join/[token]">) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-20">
      <Link href="/" className="font-serif text-xl text-stone-100">
        Memora
      </Link>
      <Suspense fallback={<p className="mt-10 text-stone-400">Joining&hellip;</p>}>
        <Join params={props.params} />
      </Suspense>
    </main>
  );
}

async function Join({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { supabase, user } = await getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/join/${token}`)}`);

  const tripId = isTokenShaped(token) ? (await supabase.rpc("join_trip", { token_hash: tokenHash(token) })).data : null;
  if (tripId) redirect(`/dashboard/trips/${tripId}`);

  return (
    <>
      <h1 className="mt-10 font-serif text-4xl text-stone-50">This invite link doesn&rsquo;t work</h1>
      <p className="mt-3 text-stone-400">
        It may have been turned off or replaced with a new one. Ask the person who shared the trip for a fresh link.
      </p>
      <Link href="/dashboard" className="mt-8 text-sm text-stone-300 underline">
        Go to your library
      </Link>
    </>
  );
}
