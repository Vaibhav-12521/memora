/**
 * Outline of India from Natural Earth 1:10m Admin 0 Countries, India point of view
 * (ne_10m_admin_0_countries_ind, public domain), which shows India's boundaries as India officially
 * recognises them. Simplified and projected (equirectangular, cos 22° correction) by scripts/extract_india.py.
 */
export const INDIA_VIEWBOX = { width: 1000, height: 1122.4 };
export const INDIA_PROJECTION = { lon0: 68.0, lat1: 37.2, k: 0.927184, scale: 36.560500 };
export const INDIA_PATHS: string[] = [];

/** Longitude/latitude → map coordinates (same projection as the outline). */
export function projectIndia(lon: number, lat: number): [number, number] {
  const p = INDIA_PROJECTION;
  return [(lon - p.lon0) * p.k * p.scale, (p.lat1 - lat) * p.scale];
}
