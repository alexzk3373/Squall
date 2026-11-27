export const DEFAULT_CENTER = { lat: 38.45045, lon: -122.74352 }

export type Kind = "rain" | "thunder" | "hail" | "tornado"
export type KindFilter = "all" | Kind
export type Tone = "danger" | "watch" | "info"

export const KIND_ORDER: Kind[] = ["tornado", "hail", "thunder", "rain"]

/** Leaflet/map colors. Keep in sync with tokens in src/styles.css. */
export const KIND_COLOR: Record<Kind, string> = {
  rain: "#4aa3ff",
  thunder: "#f0b429",
  hail: "#d5e4f2",
  tornado: "#ff4d6a",
}

export const KIND_LABEL: Record<Kind, string> = {
  rain: "Rain",
  thunder: "Thunder",
  hail: "Hail",
  tornado: "Tornado",
}

export const KIND_HINT: Record<Kind, string> = {
  rain: "Tracked echo with no severe signature",
  thunder: "Mesocyclone, or a core at 50 dBZ or higher",
  hail: "Hail probability or size on the radar",
  tornado: "Tornado vortex signature, or inside a tornado warning",
}

export type Cell = {
  id: string
  site: string
  stormId: string
  lat: number
  lon: number
  kind: Kind
  tags: string[]
  tvs: string
  meso: string
  poh: number
  posh: number
  hailIn: number
  vil: number
  dbz: number
  topKm: number
  heading: number | null
  speedKt: number
  valid: string
}

export type LngLat = [number, number]

export type Geom =
  | { type: "Polygon"; coordinates: LngLat[][] }
  | { type: "MultiPolygon"; coordinates: LngLat[][][] }

export type Warning = {
  id: string
  phenomena: string
  name: string
  wfo: string
  issued: string | null
  expires: string | null
  hail: string | null
  wind: string | null
  tornado: string | null
  emergency: boolean
  pds: boolean
  geometry: Geom
}

export type AlertItem = {
  id: string
  event: string
  severity: string
  headline: string
  area: string
  onset: string | null
  ends: string | null
}

export type Banner = {
  id: string
  title: string
  detail: string
  tone: Tone
}

export type Observation = {
  text: string
  tempF: number | null
  windMph: number | null
  windFrom: number | null
  time: string | null
  station: string | null
}

export type Hourly = {
  time: string
  tempF: number | null
  wind: string
  windDir: string
  forecast: string
  pop: number | null
}

export type Place = {
  city: string
  state: string
  radar: string
  timezone: string
  lat: number
  lon: number
}

export type RadarFrame = {
  time: number
  path: string
  forecast: boolean
}

export type Snapshot = {
  fetchedAt: string
  place: Place
  observation: Observation | null
  hourly: Hourly | null
  cells: Cell[]
  warnings: Warning[]
  alerts: AlertItem[]
  banners: Banner[]
  radar: { host: string; frames: RadarFrame[] }
  errors: string[]
}

export type Bounds = { west: number; south: number; east: number; north: number }

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]

export function compass(deg: number): string {
  const wrapped = ((deg % 360) + 360) % 360
  return COMPASS[Math.round(wrapped / 22.5) % 16] ?? "N"
}

export function kindRank(kind: Kind): number {
  return KIND_ORDER.indexOf(kind)
}

export function dbzWord(dbz: number): string {
  if (dbz >= 60) return "extreme"
  if (dbz >= 50) return "intense"
  if (dbz >= 40) return "heavy"
  if (dbz >= 30) return "moderate"
  if (dbz >= 15) return "light"
  return "weak"
}

export function warningColor(phenomena: string): string {
  if (phenomena === "TO") return KIND_COLOR.tornado
  if (phenomena === "SV" || phenomena === "MA") return KIND_COLOR.thunder
  if (phenomena === "FF" || phenomena === "FL" || phenomena === "FA") return KIND_COLOR.rain
  return "#8ea0b3"
}

export function milesBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.8
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a1 = (lat1 * Math.PI) / 180
  const a2 = (lat2 * Math.PI) / 180
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a1) * Math.cos(a2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function project(lat: number, lon: number, headingDeg: number, km: number): { lat: number; lon: number } {
  const rad = (headingDeg * Math.PI) / 180
  const dLat = (km * Math.cos(rad)) / 111.32
  const dLon = (km * Math.sin(rad)) / (111.32 * Math.cos((lat * Math.PI) / 180) || 1e-6)
  return { lat: lat + dLat, lon: lon + dLon }
}

export function knotsToMph(kt: number): number {
  return kt * 1.15078
}

export function formatClock(iso: string, timeZone: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "\u2014"
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(d)
}

export function formatWhen(iso: string | null, timeZone: string): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d)
}

export function inBounds(lat: number, lon: number, b: Bounds): boolean {
  return lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north
}

export function radarTileUrl(host: string, path: string): string {
  return `${host.replace(/\/$/, "")}${path}/256/{z}/{x}/{y}/5/1_1.png`
}

function pointInRing(lon: number, lat: number, ring: LngLat[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]?.[0]
    const yi = ring[i]?.[1]
    const xj = ring[j]?.[0]
    const yj = ring[j]?.[1]
    if (xi == null || yi == null || xj == null || yj == null) continue
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

export function geomContains(geom: Geom, lon: number, lat: number): boolean {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates
  for (const poly of polys) {
    const outer = poly[0]
    if (outer && pointInRing(lon, lat, outer)) return true
  }
  return false
}

export function geomCenter(geom: Geom): { lon: number; lat: number } | null {
  const ring = geom.type === "Polygon" ? geom.coordinates[0] : geom.coordinates[0]?.[0]
  if (!ring?.length) return null
  let lon = 0
  let lat = 0
  let n = 0
  for (const p of ring) {
    if (typeof p?.[0] !== "number" || typeof p?.[1] !== "number") continue
    lon += p[0]
    lat += p[1]
    n += 1
  }
  if (!n) return null
  return { lon: lon / n, lat: lat / n }
}

export function placeLabel(place: Place): string {
  return place.state ? `${place.city}, ${place.state}` : place.city
}
