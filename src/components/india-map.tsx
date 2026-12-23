import { INDIA_PATHS, INDIA_VIEWBOX, projectIndia } from "@/lib/geo/india";

/** An engraved-style map of India (Natural Earth, India point of view). Pure SVG, no client JS. */

const CITIES: { name: string; lon: number; lat: number; anchor?: "start" | "end" }[] = [
  { name: "New Delhi", lon: 77.21, lat: 28.61 },
  { name: "Mumbai", lon: 72.88, lat: 19.08, anchor: "end" },
  { name: "Kolkata", lon: 88.36, lat: 22.57 },
  { name: "Chennai", lon: 80.27, lat: 13.08 },
  { name: "Bengaluru", lon: 77.59, lat: 12.97, anchor: "end" },
  { name: "Jaipur", lon: 75.79, lat: 26.91, anchor: "end" },
  { name: "Guwahati", lon: 91.74, lat: 26.14 },
  { name: "Leh", lon: 77.58, lat: 34.15 },
];

const { width: W, height: H } = INDIA_VIEWBOX;
const TROPIC_Y = projectIndia(80, 23.44)[1];
const [SUN_X, SUN_Y] = projectIndia(89, 15); // Bay of Bengal

export function IndiaMap({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <div className={`relative ${className ?? ""}`}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Map of India" className="h-auto w-full">
        <defs>
          <pattern id="india-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
            <line x1="0" y1="0" x2="0" y2="9" stroke="#a8a29e" strokeWidth="1.6" />
          </pattern>
          <clipPath id="india-clip">
            {INDIA_PATHS.map((d, i) => (
              <path key={i} d={d} />
            ))}
          </clipPath>
        </defs>

        {/* sun rings in the Bay of Bengal, as on the profile cards */}
        <g className="map-fade">
          <g opacity="0.5">
          {Array.from({ length: 7 }, (_, i) => (
            <circle key={i} cx={SUN_X} cy={SUN_Y} r={34 + i * 16} fill="none" stroke="#e7e5e4" strokeWidth="0.9" opacity={0.5 - i * 0.06} />
          ))}
          <circle cx={SUN_X} cy={SUN_Y} r="26" fill="#d0653f" opacity="0.9" />
          </g>
        </g>

        {/* Tropic of Cancer */}
        <g className="map-fade">
          <line x1="0" x2={W} y1={TROPIC_Y} y2={TROPIC_Y} stroke="#57534e" strokeWidth="1" strokeDasharray="2 7" />
          <text x={W - 6} y={TROPIC_Y - 8} textAnchor="end" fill="#78716c" fontSize="24" fontStyle="italic" fontFamily="Georgia, serif">
            Tropic of Cancer
          </text>
        </g>

        {/* land: hatched, then outlined */}
        <g className="map-fade">
          <rect width={W} height={H} fill="url(#india-hatch)" clipPath="url(#india-clip)" opacity="0.6" />
        </g>
        {INDIA_PATHS.map((d, i) => (
          <path
            key={i}
            d={d}
            pathLength={1}
            fill="none"
            stroke="#e7e5e4"
            strokeWidth="1.6"
            strokeLinejoin="round"
            className="map-draw"
          />
        ))}

        <g className="map-fade" fontFamily="Georgia, serif" fontSize="27" fill="#a8a29e">
          {CITIES.map((c) => {
            const [x, y] = projectIndia(c.lon, c.lat);
            const end = c.anchor === "end";
            return (
              <g key={c.name}>
                <circle cx={x} cy={y} r="6" fill="#0c0a09" stroke="#d6d3d1" strokeWidth="2" />
                <text x={end ? x - 14 : x + 14} y={y + 9} textAnchor={end ? "end" : "start"}>
                  {c.name}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      {children}
    </div>
  );
}

export interface MapPlace {
  lon: number;
  lat: number;
  count: number;
}

/** Overlay with the places a person's photos were taken (same viewBox as the map). */
export function MapPlaces({ places }: { places: MapPlace[] }) {
  if (places.length === 0) return null;
  const max = Math.max(...places.map((p) => p.count));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full">
      {places.map((p, i) => {
        const [x, y] = projectIndia(p.lon, p.lat);
        const r = 5 + 9 * Math.sqrt(p.count / max);
        return (
          <g key={i} className="map-pin" style={{ animationDelay: `${1.6 + i * 0.05}s` }}>
            <circle cx={x} cy={y} r={r * 2.2} fill="#f59e0b" opacity="0.12" />
            <circle cx={x} cy={y} r={r} fill="#fbbf24" stroke="#0c0a09" strokeWidth="2" />
          </g>
        );
      })}
    </svg>
  );
}
