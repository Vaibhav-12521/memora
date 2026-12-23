"use client";

import { useActionState, useState, useTransition } from "react";
import { InkArt } from "@/components/ink/ink-art";
import type { ArtStyle } from "@/components/ink/draw";
import { cancelInvite, inviteByEmail, leaveTrip, makeInviteLink, removeMember, turnOffInviteLink } from "./actions";

const input =
  "w-full rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 outline-none focus:border-stone-400";
const button =
  "rounded-md bg-stone-100 px-4 py-2 text-sm font-medium text-stone-950 transition-opacity hover:opacity-90 disabled:opacity-50";

export function MemberCard(p: {
  tripId: string;
  userId: string;
  name: string;
  artStyle: ArtStyle;
  role: "owner" | "member";
  isYou: boolean;
  photos: number;
  canRemove: boolean;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <li className="overflow-hidden rounded-xl border border-stone-800 bg-stone-900/40">
      <InkArt
        variant="portrait"
        style={p.artStyle}
        seedKey={p.userId}
        initial={(p.name.trim()[0] ?? "?").toUpperCase()}
        label={`${p.name}'s card artwork`}
        className="block aspect-[16/7] w-full"
      />
      <div className="flex items-start justify-between gap-3 p-4">
        <div className="min-w-0">
          <p className="truncate font-serif text-xl text-stone-50">
            {p.name}
            {p.isYou && <span className="ml-2 text-sm text-stone-500">(you)</span>}
          </p>
          <p className="mt-1 text-sm text-stone-500">
            {p.role === "owner" ? "Trip owner" : "Friend"} · {p.photos} {p.photos === 1 ? "file" : "files"} added
          </p>
          {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
        </div>
        {p.canRemove && (
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (!window.confirm(`Remove ${p.name} from this trip? Their own albums and photos stay theirs; they just stop seeing this trip.`)) return;
              start(async () => setError((await removeMember(p.tripId, p.userId))?.error));
            }}
            className="shrink-0 text-xs text-stone-500 hover:text-red-300"
          >
            Remove
          </button>
        )}
      </div>
    </li>
  );
}

export function InviteEmailForm({ tripId }: { tripId: string }) {
  const [state, action, pending] = useActionState(inviteByEmail.bind(null, tripId), undefined);
  return (
    <form action={action} className="space-y-3">
      <div className="flex gap-3">
        <input name="email" type="email" required placeholder="friend@gmail.com" aria-label="Friend's email" className={input} />
        <button disabled={pending} className={`${button} shrink-0`}>
          {pending ? "Adding…" : "Add"}
        </button>
      </div>
      {state?.error && <p className="text-sm text-red-300">{state.error}</p>}
      {state?.result && <p className="text-sm text-emerald-300">{state.result}</p>}
    </form>
  );
}

export function PendingInvite({ tripId, email }: { tripId: string; email: string }) {
  const [pending, start] = useTransition();
  return (
    <li className="flex items-center justify-between gap-3 rounded-md border border-stone-800 px-3 py-2">
      <span className="truncate text-stone-300">
        {email} <span className="text-stone-600">· hasn&rsquo;t signed in yet</span>
      </span>
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => void (await cancelInvite(tripId, email)))}
        className="shrink-0 text-xs text-stone-500 hover:text-red-300"
      >
        Cancel
      </button>
    </li>
  );
}

export function InviteLink({ tripId, link }: { tripId: string; link: string | null }) {
  const [pending, start] = useTransition();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  if (!link) {
    return (
      <div>
        <button
          type="button"
          disabled={pending}
          onClick={() => start(async () => setError((await makeInviteLink(tripId))?.error))}
          className={button}
        >
          {pending ? "Making…" : "Make invite link"}
        </button>
        {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        <input readOnly value={link} aria-label="Invite link" onFocus={(e) => e.target.select()} className={`${input} font-mono text-xs`} />
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className={`${button} shrink-0`}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="flex gap-4 text-sm">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(`Join our trip photos on Memora: ${link}`)}`}
          target="_blank"
          rel="noreferrer noopener"
          className="text-stone-300 hover:text-stone-50"
        >
          Send on WhatsApp
        </a>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (window.confirm("Make a new link? The current link will stop working.")) start(async () => void (await makeInviteLink(tripId)));
          }}
          className="text-stone-500 hover:text-stone-200"
        >
          New link
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => start(async () => void (await turnOffInviteLink(tripId)))}
          className="text-stone-500 hover:text-red-300"
        >
          Turn off
        </button>
      </div>
    </div>
  );
}

export function LeaveTrip({ tripId }: { tripId: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        if (window.confirm("Leave this trip? You'll stop seeing it. Albums and photos you added stay yours.")) start(async () => void (await leaveTrip(tripId)));
      }}
      className="text-sm text-stone-500 hover:text-red-300"
    >
      Leave this trip
    </button>
  );
}
