"use client";

import { useActionState } from "react";
import { createAlbum, createTrip, type FormState } from "./actions";

const input =
  "w-full rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 outline-none focus:border-stone-400";
const button =
  "rounded-md bg-stone-100 px-4 py-2 text-sm font-medium text-stone-950 transition-opacity hover:opacity-90 disabled:opacity-50";

export function NewTripForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createTrip, undefined);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <input name="title" required placeholder="Trip name, e.g. Nainital" className={`${input} sm:col-span-2`} />
      <input name="location" placeholder="Where (optional)" className={`${input} sm:col-span-2`} />
      <label className="text-xs text-stone-500">
        From
        <input name="start_date" type="date" className={`${input} mt-1`} />
      </label>
      <label className="text-xs text-stone-500">
        To
        <input name="end_date" type="date" className={`${input} mt-1`} />
      </label>
      <div className="flex items-center gap-3 sm:col-span-2">
        <button disabled={pending} className={button}>
          {pending ? "Saving…" : "Add trip"}
        </button>
        {state?.error && <p className="text-sm text-red-300">{state.error}</p>}
      </div>
    </form>
  );
}

export function NewAlbumForm({ trips, defaultTripId }: { trips: { id: string; title: string }[]; defaultTripId?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createAlbum, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input name="title" required placeholder="Album name, e.g. Day 1" className={`${input} min-w-48 flex-1`} />
      {defaultTripId ? (
        <input type="hidden" name="trip_id" value={defaultTripId} />
      ) : (
        <select name="trip_id" className={`${input} w-auto`} defaultValue="">
          <option value="">No trip</option>
          {trips.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      )}
      <button disabled={pending} className={button}>
        {pending ? "Creating…" : "Create album"}
      </button>
      {state?.error && <p className="w-full text-sm text-red-300">{state.error}</p>}
    </form>
  );
}
