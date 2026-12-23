import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/server/auth";

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // quote, and defuse spreadsheet formulas in user-supplied text
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** sorted.csv / duplicates.csv for an album, like claude-photo-sorter writes. */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/albums/[id]/export">) {
  const { id } = await ctx.params;
  const type = request.nextUrl.searchParams.get("type") === "duplicates" ? "duplicates" : "sorted";
  const { supabase, user } = await getUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });

  const { data: album } = await supabase.from("albums").select("title").eq("id", id).maybeSingle();
  if (!album) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const [{ data: media }, { data: cats }] = await Promise.all([
    supabase
      .from("media")
      .select("id, original_filename, mime_type, size_bytes, sha256, taken_at, category_key, sort_source, sort_reason, duplicate_of, duplicate_kind")
      .eq("album_id", id)
      .eq("status", "ready")
      .order("created_at"),
    supabase.from("categories").select("key, label"),
  ]);
  const label = new Map((cats ?? []).map((c) => [c.key, c.label]));
  const name = new Map((media ?? []).map((m) => [m.id, m.original_filename]));

  let rows: unknown[][];
  if (type === "sorted") {
    rows = [["file", "folder", "how", "reason", "type", "size_bytes", "taken_at", "sha256"]];
    for (const m of media ?? []) {
      rows.push([
        m.original_filename,
        m.category_key ? (label.get(m.category_key) ?? m.category_key) : "To sort",
        m.sort_source ?? "",
        m.sort_reason ?? "",
        m.mime_type,
        m.size_bytes,
        m.taken_at ?? "",
        m.sha256,
      ]);
    }
  } else {
    rows = [["file", "duplicate_of_kept_file", "kind", "size_bytes"]];
    for (const m of media ?? []) {
      if (m.duplicate_of) rows.push([m.original_filename, name.get(m.duplicate_of) ?? m.duplicate_of, m.duplicate_kind, m.size_bytes]);
    }
  }
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const filename = `${album.title.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "album"} - ${type}.csv`;
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${type}.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "private, no-store",
    },
  });
}
