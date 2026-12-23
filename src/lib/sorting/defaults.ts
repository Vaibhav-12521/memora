import type { Category } from "./types";

/**
 * The starting folders, from claude-photo-sorter's categories.json (MIT, © Ashish Sukralia,
 * Divy Kairoth). Kept in step with the seed in the 20261223095716 migration.
 */
export const DEFAULT_CATEGORIES: Category[] = [
  { key: "selfies", kind: "photo", label: "Selfies", emoji: "🤳", rule: "front-camera and mirror selfies of one person", position: 10 },
  { key: "people", kind: "photo", label: "People & family", emoji: "👨‍👩‍👧", rule: "photos of other people, groups, family, friends, portraits taken by someone else", position: 20 },
  { key: "pets", kind: "photo", label: "Pets & animals", emoji: "🐶", rule: "dogs, cats, any animal is the main subject", position: 30 },
  { key: "food", kind: "photo", label: "Food & drinks", emoji: "🍜", rule: "meals, snacks, drinks, cafes, the food is the subject", position: 40 },
  { key: "travel", kind: "photo", label: "Travel & nature", emoji: "🏔️", rule: "mountains, beaches, landscapes, monuments, trips, sky and sunsets", position: 50 },
  { key: "city", kind: "photo", label: "City & nights out", emoji: "🌃", rule: "streets, buildings, malls, cars, concerts, events, night city", position: 60 },
  { key: "home", kind: "photo", label: "Home & everyday", emoji: "🏠", rule: "rooms, desk setups, objects, shopping, products, anything everyday", position: 70 },
  { key: "docs", kind: "photo", label: "Documents & receipts", emoji: "🧾", rule: "photos of paper (IDs, bills, notes, whiteboards) and screenshots of payments, bookings, tickets, orders", position: 80 },
  { key: "memes", kind: "photo", label: "Memes & saved posts", emoji: "💡", rule: "screenshots of other people's posts, reels, tweets, articles, memes, ideas saved for later", position: 90 },
  { key: "screenshots", kind: "photo", label: "Other screenshots", emoji: "📱", rule: "any other screenshot: chats, apps, settings, maps, emails", position: 100 },
  { key: "vtalk", kind: "video", label: "Talking & selfie videos", emoji: "🎙️", rule: "a person talking to the camera, vlogs, selfie videos", position: 110 },
  { key: "vtravel", kind: "video", label: "Travel clips", emoji: "🚗", rule: "trips, landscapes, roads, outdoor scenery", position: 120 },
  { key: "vscreen", kind: "video", label: "Screen recordings", emoji: "🖥️", rule: "recordings of a phone or computer screen", position: 130 },
  { key: "vclips", kind: "video", label: "Everyday clips", emoji: "🎬", rule: "every other video: friends, family, pets, food, events", position: 140 },
];
