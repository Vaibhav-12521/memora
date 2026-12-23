# Sorting, previews and profile cards

## What happens on upload

While a file uploads, the browser also:

1. reads camera details (EXIF): date taken, camera, lens, GPS place (`exifr`);
2. makes a 320 px square JPEG preview (and a 1600 px one for HEIC, which browsers can't show; decoded with `heic-to`);
3. computes a 64-bit perceptual fingerprint (pHash) of the preview, using the same recipe as Python `imagehash.phash`.

The original is only read and is uploaded untouched. Previews go through `POST /api/media/:id/preview`.
The server checks they are JPEGs within size limits, stores them next to the original
(`u/<owner>/m/<media>/preview/thumb.jpg`), and records which provider holds them. If a preview fails, the upload still succeeds and the tile shows a placeholder.

## Sorting (per album, "Sort photos")

`src/lib/sorting/` holds the pure logic, and `src/server/sorting.ts` runs it with the signed-in person's own database client. Row-level security and column grants allow it to change only the folder and duplicate labels.

- **Folders** are per person (`categories`). The 14 defaults come from claude-photo-sorter. People can rename and describe folders, add their own, or remove them. Removing a folder never removes files: they go back to *To sort*.
- **Rule sorter** (`rules.ts`, no AI) only decides what is reliable:

  | Folder | How it is detected |
  |---|---|
  | Screenshots | screenshot filenames, or a PNG without camera details |
  | Selfies | front-camera lens |
  | Documents | scan, receipt or ticket filenames |
  | Screen recordings | screen-recording filenames |
  | Everyday clips | every other video |

  Everything else stays in **To sort**, with a reason, instead of being guessed.
- **Duplicates** (`duplicates.ts`):
  - **Exact copies:** same SHA-256.
  - **Near copies:** pHash distance ≤ 4. For screenshots, the hash and the dimensions must match exactly.
  - The biggest file in each group is kept. The others are *marked* for review in **Duplicates · review**. Nothing is deleted.
- **Manual moves win:** files a person moved keep their folder on every later sort.
- **Export:** `sorted.csv` and `duplicates.csv` per album.
- **Adding AI later:** implement `Classifier` (`src/lib/sorting/types.ts`) and pass it to `sortAlbum`. Callers, the database and the UI stay the same. The folder descriptions (`rule`) are written for that.

## Profile cards and drawn art

`src/components/ink/` draws everything with canvas code: no images or assets. The art comes in four styles: engraving, paper cut-out, sumi-e ink and risograph.

- Each person's card is seeded by their id, so it is unique to them and stable across visits. They pick the style.
- The same code draws the empty-album and empty-library scenes and the sorting show.
- Animations respect `prefers-reduced-motion` and pause off-screen.

## Credits

- Folder set, duplicate approach and the "photos fly into folders" idea: [claude-photo-sorter](https://github.com/sukralia/claude-photo-sorter) by Ashish Sukralia and Divy Kairoth (MIT). This port is in TypeScript; no Python code was copied.
- Drawing styles inspired by [drawn-by-code](https://github.com/illodev/drawn-by-code) by illodev (MIT). The drawing code here is original; none of its films, fonts or sounds are used.
- `heic-to` (LGPL-3.0) is used unmodified as a separate, lazily loaded browser chunk. `exifr` is MIT.

## Status

- **Tested locally:**
  - pHash, duplicate grouping, rule sorter and default folders (`tests/sorting.test.ts`).
  - Database rules (`npm run test:db`): private folders, label-only updates, "duplicate of" restricted to the same person, folder removal keeping files.
- **Live test written, runs after the migration is applied:** `tests/live.sorting.test.ts`.
- **Not yet tested in a real browser:**
  - HEIC decoding, video first-frame previews and EXIF reading.
  - The sort animation with real photos.

## Map of India (home page)

The outline comes from Natural Earth 1:10m Admin 0 Countries, **India point of view** (`ne_10m_admin_0_countries_ind`, public domain). That version shows India's boundaries as India officially recognises them: all of Jammu & Kashmir and Ladakh, including Aksai Chin, and Arunachal Pradesh. It also includes the Andaman & Nicobar and Lakshadweep islands.

`scripts/extract_india.py` simplifies the outline, projects it and writes `src/lib/geo/india.ts`. The map is plain SVG, so it needs no map service or key.

Signed-in people also see amber dots where their own photos were taken. The dots come from the GPS in their photos, grouped into roughly 50 km cells, and are read under their own row-level security. Nobody else sees them.
