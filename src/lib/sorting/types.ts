/** A sorting folder. `rule` describes what belongs in it (for people, and for an AI sorter later). */
export interface Category {
  key: string;
  kind: "photo" | "video";
  label: string;
  emoji: string;
  rule: string;
  position: number;
}

/** What the sorter knows about a file. Never the file itself. */
export interface SortItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  phash: string | null;
  width: number | null;
  height: number | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lens: string | null;
  createdAt: string;
}

export interface Assignment {
  key: string | null; // null = "To sort": the sorter couldn't decide
  reason: string;
}

/**
 * Something that picks a folder for each file. The rule-based sorter is the first one;
 * an AI sorter can be added later as another implementation without changing callers.
 */
export interface Classifier {
  readonly id: "rules" | "ai";
  classify(items: SortItem[], categories: Category[]): Promise<Map<string, Assignment>>;
}

export const isVideo = (item: Pick<SortItem, "mimeType" | "filename">) =>
  item.mimeType.startsWith("video/") || /\.(mov|mp4|m4v|3gp|avi|mkv|webm|mts)$/i.test(item.filename);
