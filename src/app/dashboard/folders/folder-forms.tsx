"use client";

import { useActionState, useState, useTransition } from "react";
import type { Category } from "@/lib/sorting/types";
import type { FormState } from "../actions";
import { addFolder, deleteFolder, restoreDefaultFolders, updateFolder } from "./actions";

const input =
  "rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 outline-none focus:border-stone-400";
const button =
  "rounded-md bg-stone-100 px-4 py-2 text-sm font-medium text-stone-950 transition-opacity hover:opacity-90 disabled:opacity-50";

export function FolderRow({ folder, count }: { folder: Category; count: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateFolder, undefined);
  const [removing, startRemove] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <li className="py-4">
      <form action={action} className="grid gap-3 sm:grid-cols-[4rem_1fr_auto]">
        <input type="hidden" name="key" value={folder.key} />
        <input name="emoji" defaultValue={folder.emoji} aria-label="Emoji" className={`${input} text-center`} maxLength={16} />
        <input name="label" defaultValue={folder.label} aria-label="Folder name" required maxLength={60} className={input} />
        <span className="self-center text-right text-sm text-stone-500">
          {count} {count === 1 ? "file" : "files"}
        </span>
        <textarea
          name="rule"
          defaultValue={folder.rule}
          aria-label="What goes in this folder"
          rows={2}
          maxLength={400}
          className={`${input} sm:col-span-3`}
        />
        <div className="flex items-center gap-4 sm:col-span-3">
          <button disabled={pending} className={button}>
            {pending ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={() => {
              const msg = count
                ? `Remove "${folder.label}"? Its ${count} ${count === 1 ? "file goes" : "files go"} back to To sort. No files are deleted.`
                : `Remove "${folder.label}"?`;
              if (!window.confirm(msg)) return;
              startRemove(async () => setError((await deleteFolder(folder.key))?.error));
            }}
            className="text-sm text-stone-500 hover:text-red-300"
          >
            Remove
          </button>
          {state?.saved && !pending && <span className="text-sm text-emerald-300">Saved</span>}
          {(state?.error || error) && <span className="text-sm text-red-300">{state?.error ?? error}</span>}
        </div>
      </form>
    </li>
  );
}

export function AddFolderForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addFolder, undefined);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[4rem_1fr_9rem]">
      <input name="emoji" placeholder="🏖️" aria-label="Emoji" className={`${input} text-center`} maxLength={16} />
      <input name="label" placeholder="Folder name, e.g. Beaches" aria-label="Folder name" required maxLength={60} className={input} />
      <select name="kind" aria-label="For" className={input} defaultValue="photo">
        <option value="photo">Photos</option>
        <option value="video">Videos</option>
      </select>
      <textarea
        name="rule"
        placeholder="What goes in it, e.g. sand, sea and sunsets on the coast"
        aria-label="What goes in this folder"
        rows={2}
        maxLength={400}
        className={`${input} sm:col-span-3`}
      />
      <div className="flex items-center gap-3 sm:col-span-3">
        <button disabled={pending} className={button}>
          {pending ? "Adding…" : "Add folder"}
        </button>
        {state?.error && <p className="text-sm text-red-300">{state.error}</p>}
      </div>
    </form>
  );
}

export function RestoreDefaults() {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => start(async () => void (await restoreDefaultFolders()))}
      className="text-sm text-stone-500 hover:text-stone-200"
    >
      {pending ? "Restoring…" : "Bring back any default folders I removed"}
    </button>
  );
}
