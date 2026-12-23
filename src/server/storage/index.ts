import "server-only";
import { createStorageSystem, type StorageSystem } from "./bootstrap";

export * from "./types";
export * from "./errors";
export { StorageRouter } from "./router";
export type { RoutingDecision, ReplicaLocation } from "./router";
export { verifyObject } from "./checksum";
export { originalObjectKey, previewObjectKey } from "./keys";
export type { PreviewVariant } from "./keys";
export { sha256Hex } from "./checksum";

let system: StorageSystem | undefined;

/** Process-wide storage system. Server code only — importing this from a client component fails the build. */
export function getStorage(): StorageSystem {
  system ??= createStorageSystem(process.env);
  return system;
}
