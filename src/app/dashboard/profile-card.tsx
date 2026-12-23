"use client";

import { useActionState, useState } from "react";
import { InkArt } from "@/components/ink/ink-art";
import { ART_STYLES, type ArtStyle } from "@/components/ink/draw";
import { formatBytes } from "@/lib/format";
import { updateProfile, type FormState } from "./actions";

export interface ProfileStats {
  id: string;
  name: string;
  email: string;
  artStyle: ArtStyle;
  memberSince: string;
  photos: number;
  videos: number;
  bytes: number;
  trips: number;
  albums: number;
  topFolders: { emoji: string; label: string; count: number }[];
}

export function ProfileCard({ p }: { p: ProfileStats }) {
  const [editing, setEditing] = useState(false);
  const [style, setStyle] = useState<ArtStyle>(p.artStyle);
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, form) => {
    const res = await updateProfile(prev, form);
    if (res?.saved) setEditing(false);
    return res;
  }, undefined);
  const initial = (p.name.trim()[0] ?? "M").toUpperCase();

  return (
    <article className="overflow-hidden rounded-xl border border-stone-800 bg-stone-900/40">
      <div className="relative">
        <InkArt
          key={style}
          variant="portrait"
          style={style}
          seedKey={p.id}
          initial={initial}
          label={`${p.name}'s profile artwork, drawn in the ${ART_STYLES.find((s) => s.id === style)?.label} style`}
          className="block aspect-[16/7] w-full"
        />
      </div>

      <div className="p-6">
        {editing ? (
          <form action={action} className="space-y-4">
            <label className="block text-xs text-stone-500">
              Name
              <input
                name="display_name"
                defaultValue={p.name}
                required
                maxLength={80}
                className="mt-1 w-full rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 outline-none focus:border-stone-400"
              />
            </label>
            <fieldset>
              <legend className="text-xs text-stone-500">Card artwork</legend>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {ART_STYLES.map((s) => (
                  <label
                    key={s.id}
                    className={`cursor-pointer rounded-md border px-3 py-2 text-center text-sm ${
                      style === s.id ? "border-stone-100 text-stone-50" : "border-stone-700 text-stone-400 hover:border-stone-500"
                    }`}
                  >
                    <input
                      type="radio"
                      name="art_style"
                      value={s.id}
                      checked={style === s.id}
                      onChange={() => setStyle(s.id)}
                      className="sr-only"
                    />
                    {s.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex items-center gap-3">
              <button
                disabled={pending}
                className="rounded-md bg-stone-100 px-4 py-2 text-sm font-medium text-stone-950 hover:opacity-90 disabled:opacity-50"
              >
                {pending ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStyle(p.artStyle);
                  setEditing(false);
                }}
                className="text-sm text-stone-500 hover:text-stone-200"
              >
                Cancel
              </button>
              {state?.error && <p className="text-sm text-red-300">{state.error}</p>}
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h3 className="truncate font-serif text-3xl text-stone-50">{p.name}</h3>
                <p className="mt-1 truncate text-sm text-stone-500">
                  {p.email} · since {new Date(p.memberSince).toLocaleDateString(undefined, { month: "short", year: "numeric" })}
                </p>
              </div>
              <button type="button" onClick={() => setEditing(true)} className="shrink-0 text-sm text-stone-400 hover:text-stone-100">
                Edit
              </button>
            </div>
            <dl className="mt-6 grid grid-cols-3 gap-4 sm:grid-cols-5">
              <Stat label="Photos" value={p.photos} />
              <Stat label="Videos" value={p.videos} />
              <Stat label="Stored" value={formatBytes(p.bytes)} />
              <Stat label="Trips" value={p.trips} />
              <Stat label="Albums" value={p.albums} />
            </dl>
            {p.topFolders.length > 0 && (
              <ul className="mt-6 flex flex-wrap gap-2 text-xs">
                {p.topFolders.map((f) => (
                  <li key={f.label} className="rounded-full border border-stone-700 px-3 py-1 text-stone-300">
                    {f.emoji} {f.label} <span className="text-stone-500">{f.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div>
      <dt className="text-xs text-stone-500">{label}</dt>
      <dd className="mt-1 font-serif text-2xl tabular-nums text-stone-100">{value}</dd>
    </div>
  );
}

export function FriendCard({ friend }: { friend: { id: string; name: string; artStyle: ArtStyle; trips: number; photos: number } }) {
  return (
    <li className="flex overflow-hidden rounded-xl border border-stone-800 bg-stone-900/40">
      <InkArt
        variant="portrait"
        style={friend.artStyle}
        seedKey={friend.id}
        initial={(friend.name.trim()[0] ?? "?").toUpperCase()}
        label={`${friend.name}'s card artwork`}
        className="block h-24 w-28 shrink-0"
      />
      <div className="min-w-0 p-4">
        <p className="truncate font-serif text-xl text-stone-50">{friend.name}</p>
        <p className="mt-1 text-sm text-stone-500">
          {friend.trips} {friend.trips === 1 ? "trip" : "trips"} together · {friend.photos} {friend.photos === 1 ? "file" : "files"} shared
        </p>
      </div>
    </li>
  );
}
