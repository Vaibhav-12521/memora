import type { Category } from "@/lib/sorting/types";

export interface ViewMedia {
  id: string;
  /** uploaded by the person viewing (only they can sort/move it) */
  mine: boolean;
  addedBy: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  takenAt: string | null;
  category: string | null;
  reason: string | null;
  source: "rules" | "manual" | "ai" | null;
  sortedAt: string | null;
  duplicateOf: string | null;
  duplicateKind: "exact" | "near" | null;
  thumb: string | null;
  hasDisplay: boolean;
  viewable: "image" | "video" | null;
  isVideo: boolean;
  width: number | null;
  height: number | null;
  camera: string | null;
  lens: string | null;
  latitude: number | null;
  longitude: number | null;
}

export type FolderCategory = Category & { count: number };

export const TO_SORT = "__to_sort";
export const DUPLICATES = "__duplicates";
export const ALL = "__all";
export const FRIENDS = "__friends";
