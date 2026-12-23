import Link from "next/link";
import { signOut } from "./actions";

export function DashboardHeader({ email }: { email: string }) {
  return (
    <header className="flex items-center justify-between gap-4">
      <Link href="/dashboard" className="font-serif text-xl tracking-wide text-stone-100">
        Memora
      </Link>
      <nav className="flex items-center gap-5 text-sm text-stone-400">
        <Link href="/dashboard/folders" className="hover:text-stone-100">
          Folders
        </Link>
        <Link href="/storage" className="hover:text-stone-100">
          Storage
        </Link>
        <span className="hidden text-stone-600 sm:inline">{email}</span>
        <form action={signOut}>
          <button className="hover:text-stone-100">Sign out</button>
        </form>
      </nav>
    </header>
  );
}
