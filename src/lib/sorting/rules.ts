import { isVideo, type Assignment, type Category, type Classifier, type SortItem } from "./types";

/**
 * Sorting without AI: only what can be told reliably from the filename, file type and
 * camera details. Anything it can't tell (food vs. people vs. travel...) stays in
 * "To sort" with the reason, instead of being guessed.
 */

const SCREENSHOT_NAME = /screen ?shot|screen_shot|screenshot|^capture|snip|^scr_?\d|^img_\d+_\d+_screenshot/i;
const SCREEN_RECORDING_NAME = /^rpreplay|screen ?record|screenrecord|screen_record|^record_|^xrecorder|^az_recorder/i;
const DOCUMENT_NAME = /camscanner|^scan|scanned|receipt|invoice|bill_|^doc_|document|boarding ?pass|ticket/i;
const SELFIE_LENS = /front|selfie|true ?depth/i;

function hasCamera(item: SortItem) {
  return Boolean(item.cameraMake || item.cameraModel);
}

export function classifyOne(item: SortItem, has: (key: string) => boolean): Assignment {
  const name = item.filename;
  if (isVideo(item)) {
    if (SCREEN_RECORDING_NAME.test(name) && has("vscreen")) return { key: "vscreen", reason: "Screen-recording filename" };
    if (has("vclips")) return { key: "vclips", reason: "Video (detailed video sorting needs AI)" };
    return { key: null, reason: "Video" };
  }
  if (SCREENSHOT_NAME.test(name) && has("screenshots")) return { key: "screenshots", reason: "Screenshot filename" };
  if (DOCUMENT_NAME.test(name) && has("docs")) return { key: "docs", reason: "Document or scan filename" };
  if (item.lens && SELFIE_LENS.test(item.lens) && has("selfies")) return { key: "selfies", reason: "Taken with the front camera" };
  if (item.mimeType === "image/png" && !hasCamera(item) && has("screenshots")) {
    return { key: "screenshots", reason: "PNG without camera details" };
  }
  return { key: null, reason: hasCamera(item) ? "Camera photo: needs a look to sort" : "No details to sort by" };
}

export const rulesClassifier: Classifier = {
  id: "rules",
  async classify(items: SortItem[], categories: Category[]) {
    const keys = new Set(categories.map((c) => c.key));
    const has = (k: string) => keys.has(k);
    return new Map(items.map((i) => [i.id, classifyOne(i, has)]));
  },
};
