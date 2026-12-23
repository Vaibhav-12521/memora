import { MemoryStorageProvider } from "@/server/storage/providers/memory";
import { runProviderConformance } from "./conformance/provider-conformance";

// Small part size keeps the multipart test fast; the logic is identical.
runProviderConformance("memory (mock)", () => new MemoryStorageProvider("memory-test", { minPartSizeBytes: 64 * 1024 }), {
  multipart: true,
});
