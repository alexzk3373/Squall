import { createServerFn } from "@tanstack/react-start"
import {
  type AlertItem,
  type Banner,
  type Cell,
  type Geom,
  type Hourly,
  type Kind,
  type LngLat,
  type Observation,
  type Place,
  type RadarFrame,
  type Snapshot,
  type Warning,
  formatWhen,
  geomContains,
} from "@/lib/storm"

const NWS_HEADERS = {
  "User-Agent": "SquallRadar/1.0 (storm-cell radar; contact: squall@localhost)",
  Accept: "application/geo+json, application/json",
}

const cache = new Map<string, { at: number; snap: Snapshot }>()

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN
  return Number.isFinite(n) ? n : 0
}

function qv(node: unknown): number | null {
  const value = rec(node)?.value
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function cleanToken(v: unknown): string {
  if (v == null) return "NONE"
  const s = String(v).trim()
  if (!s || s.toLowerCase() === "null" || s.toLowerCase() === "none") return "NONE"
  return s
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12000)
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal })
    if (!res.ok) throw new Error(`${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function asGeom(input: unknown): Geom | null {
  const g = rec(input)
  if (!g) return null
  if (g.type !== "Polygon" && g.type !== "MultiPolygon") return null
  if (!Array.isArray(g.coordinates)) return null
  return { type: g.type, coordinates: slimCoords(g.coordinates) as Geom["coordinates"] } as Geom
}

function slimCoords(coords: unknown): unknown {
  if (!Array.isArray(coords)) return coords
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    return [Math.round(coords[0] * 1e4) / 1e4, Math.round(coords[1] * 1e4) / 1e4] satisfies LngLat
  }
  return coords.map(slimCoords)
}

function classify(raw: Record<string, unknown>): { kind: Kind; tags: string[] } {
  const tvs = cleanToken(raw.tvs).toUpperCase()
  const mesoRaw = cleanToken(raw.meso).toUpperCase()
  const mesoN = Number(mesoRaw)
  const hasTvs = tvs !== "NONE" && tvs !== "NO" && tvs !== "0"
  const hasMeso = mesoRaw !== "NONE" && mesoRaw !== "NO" && mesoRaw !== "0" && mesoN !== 0
  const poh = num(raw.poh)
  const posh = num(raw.posh)
  const hail = num(raw.max_size)
  const dbz = num(raw.max_dbz)
  const hailThreat = poh >= 30 || posh >= 10 || hail >= 0.5
  const severeHail = posh >= 50 || hail >= 1
  const tags: string[] = []
  if (hasTvs) tags.push("tornado vortex")
  if (hailThreat) tags.push(severeHail ? "severe hail" : "hail")
  if (hasMeso) tags.push("mesocyclone")
  else if (dbz >= 50) tags.push("intense core")

  let kind: Kind = "rain"
  if (hasTvs) kind = "tornado"
  else if (hailThreat) kind = "hail"
  else if (hasMeso || dbz >= 50) kind = "thunder"
  if (kind === "rain" && tags.length === 0) tags.push("rain")
  return { kind, tags }
}

function alertTone(event: string, severity: string): Banner["tone"] {
  const e = event.toLowerCase()
  if (e.includes("tornado") || severity === "Extreme") return "danger"
  if (e.includes("warning") || severity === "Severe") return "danger"
  if (e.includes("watch") || e.includes("advisory")) return "watch"
  return "info"
}

async function loadPlace(lat: number, lon: number): Promise<{
  place: Place
  observation: Observation | null
  hourly: Hourly | null
  alerts: AlertItem[]
}> {
  const points = rec(await getJson(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, NWS_HEADERS))
  const props = rec(points?.properties) ?? {}
  const rel = rec(rec(props.relativeLocation)?.properties) ?? {}
  const place: Place = {
    city: typeof rel.city === "string" ? rel.city : "Your area",
    state: typeof rel.state === "string" ? rel.state : "",
    radar: typeof props.radarStation === "string" ? props.radarStation : "",
    timezone: typeof props.timeZone === "string" ? props.timeZone : "America/Los_Angeles",
    lat,
    lon,
  }
  const forecastUrl = typeof props.forecastHourly === "string" ? props.forecastHourly : ""
  const stationsUrl = typeof props.observationStations === "string" ? props.observationStations : ""
  const [observation, hourly, alerts] = await Promise.all([
    stationsUrl ? loadObs(stationsUrl) : Promise.resolve(null),
    forecastUrl ? loadHourly(forecastUrl) : Promise.resolve(null),
    loadAlerts(lat, lon),
  ])
  return { place, observation, hourly, alerts }
}

async function loadObs(stationsUrl: string): Promise<Observation | null> {
  const data = rec(await getJson(stationsUrl, NWS_HEADERS))
  const features = Array.isArray(data?.features) ? data.features : []
  for (const feature of features.slice(0, 5)) {
    const id = rec(rec(feature)?.properties)?.stationIdentifier
    if (typeof id !== "string" || !id) continue
    try {
      const obs = rec(await getJson(`https://api.weather.gov/stations/${id}/observations/latest`, NWS_HEADERS))
      const p = rec(obs?.properties) ?? {}
      const tempC = qv(p.temperature)
      const text = typeof p.textDescription === "string" ? p.textDescription : ""
      if (!text && tempC == null) continue
      return {
        text: text || "Conditions updating",
        tempF: tempC == null ? null : Math.round((tempC * 9) / 5 + 32),
        windMph: qv(p.windSpeed) == null ? null : Math.round((qv(p.windSpeed) as number) * 2.23694),
        windFrom: qv(p.windDirection),
        time: typeof p.timestamp === "string" ? p.timestamp : null,
        station: id,
      }
    } catch {
      continue
    }
  }
  return null
}

async function loadHourly(url: string): Promise<Hourly | null> {
  const data = rec(await getJson(url, NWS_HEADERS))
  const periods = rec(data?.properties)?.periods
  const p = Array.isArray(periods) ? rec(periods[0]) : null
  if (!p) return null
  return {
    time: typeof p.startTime === "string" ? p.startTime : "",
    tempF: typeof p.temperature === "number" ? p.temperature : null,
    wind: typeof p.windSpeed === "string" ? p.windSpeed : "",
    windDir: typeof p.windDirection === "string" ? p.windDirection : "",
    forecast: typeof p.shortForecast === "string" ? p.shortForecast : "",
    pop: qv(p.probabilityOfPrecipitation),
  }
}

async function loadAlerts(lat: number, lon: number): Promise<AlertItem[]> {
  const data = rec(
    await getJson(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`, NWS_HEADERS),
  )
  const features = Array.isArray(data?.features) ? data.features : []
  const alerts: AlertItem[] = []
  for (const feature of features) {
    const f = rec(feature)
    const p = rec(f?.properties) ?? {}
    const event = typeof p.event === "string" ? p.event : "Weather alert"
    alerts.push({
      id: typeof p.id === "string" ? p.id : `${event}-${alerts.length}`,
      event,
      severity: typeof p.severity === "string" ? p.severity : "",
      headline: typeof p.headline === "string" ? p.headline : "",
      area: typeof p.areaDesc === "string" ? p.areaDesc : "",
      onset: typeof p.onset === "string" ? p.onset : null,
      ends: typeof p.ends === "string" ? p.ends : null,
    })
  }
  return alerts.slice(0, 8)
}

async function loadCells(): Promise<Cell[]> {
  const data = rec(await getJson("https://mesonet.agron.iastate.edu/geojson/nexrad_attr.geojson", { Accept: "application/json" }))
  const features = Array.isArray(data?.features) ? data.features : []
  const seen = new Set<string>()
  const cells: Cell[] = []
  for (const feature of features) {
    const f = rec(feature)
    const p = rec(f?.properties)
    const g = rec(f?.geometry)
    const coords = Array.isArray(g?.coordinates) ? g.coordinates : null
    if (!p || !coords || typeof coords[0] !== "number" || typeof coords[1] !== "number") continue
    const lon = coords[0]
    const lat = coords[1]
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    const site = String(p.nexrad ?? "")
    const stormId = String(p.storm_id ?? "")
    let id = `${site}-${stormId}`
    if (seen.has(id)) id = `${id}-${cells.length}`
    seen.add(id)
    const typed = classify(p)
    const speedKt = Math.max(0, Math.round(num(p.sknt)))
    // NEXRAD drct is where the cell is coming from, not where it is going.
    // Southwest (about 225°) means the storm is moving toward the northeast.
    const fromDeg = ((num(p.drct) % 360) + 360) % 360
    const heading = speedKt > 0 ? (fromDeg + 180) % 360 : null
    cells.push({
      id,
      site,
      stormId,
      lat,
      lon,
      kind: typed.kind,
      tags: typed.tags,
      tvs: cleanToken(p.tvs),
      meso: cleanToken(p.meso),
      poh: Math.round(num(p.poh)),
      posh: Math.round(num(p.posh)),
      hailIn: Math.round(num(p.max_size) * 100) / 100,
      vil: Math.round(num(p.vil)),
      dbz: Math.round(num(p.max_dbz)),
      topKm: Math.round(num(p.top) * 10) / 10,
      heading,
      speedKt,
      valid: typeof p.valid === "string" ? p.valid : "",
    })
  }
  return cells
}

async function loadWarnings(): Promise<Warning[]> {
  const data = rec(await getJson("https://mesonet.agron.iastate.edu/geojson/sbw.geojson", { Accept: "application/json" }))
  const features = Array.isArray(data?.features) ? data.features : []
  const warnings: Warning[] = []
  for (const feature of features) {
    const f = rec(feature)
    const p = rec(f?.properties) ?? {}
    const geometry = asGeom(f?.geometry)
    if (!geometry) continue
    const phenomena = typeof p.phenomena === "string" ? p.phenomena : ""
    const wfo = typeof p.wfo === "string" ? p.wfo : ""
    const eventid = p.eventid == null ? "" : String(p.eventid)
    warnings.push({
      id: `${wfo}-${phenomena}-${eventid}-${warnings.length}`,
      phenomena,
      name: typeof p.ps === "string" ? p.ps : phenomena || "Warning",
      wfo,
      issued: typeof p.issue === "string" ? p.issue : null,
      expires: typeof p.expire === "string" ? p.expire : null,
      hail: p.hailtag == null || p.hailtag === "" ? null : String(p.hailtag),
      wind: p.windtag == null || p.windtag === "" ? null : String(p.windtag),
      tornado: p.tornadotag == null || p.tornadotag === "" ? null : String(p.tornadotag),
      emergency: Boolean(p.is_emergency),
      pds: Boolean(p.is_pds),
      geometry,
    })
  }
  const rank = (code: string) => (code === "TO" ? 0 : code === "SV" ? 1 : code === "FF" ? 2 : code === "MA" ? 3 : 4)
  warnings.sort((a, b) => rank(a.phenomena) - rank(b.phenomena))
  return warnings.slice(0, 80)
}

async function loadRadar(): Promise<{ host: string; frames: RadarFrame[] }> {
  const data = rec(await getJson("https://api.rainviewer.com/public/weather-maps.json", { Accept: "application/json" }))
  const host = typeof data?.host === "string" ? data.host : "https://tilecache.rainviewer.com"
  const radar = rec(data?.radar) ?? {}
  const past = Array.isArray(radar.past) ? radar.past : []
  const nowcast = Array.isArray(radar.nowcast) ? radar.nowcast : []
  const frames: RadarFrame[] = []
  const push = (item: unknown, forecast: boolean) => {
    const frame = rec(item)
    if (!frame || typeof frame.path !== "string" || typeof frame.time !== "number") return
    frames.push({ time: frame.time, path: frame.path, forecast })
  }
  for (const item of past.slice(-8)) push(item, false)
  for (const item of nowcast) push(item, true)
  return { host, frames }
}

function upgradeCells(cells: Cell[], warnings: Warning[]): Cell[] {
  const polys = warnings.filter((w) => w.phenomena === "TO" || w.phenomena === "SV")
  if (!polys.length) return cells
  const ordered = [...polys].sort((a, b) => (a.phenomena === "TO" ? 1 : 0) - (b.phenomena === "TO" ? 1 : 0))
  return cells.map((cell) => {
    let kind = cell.kind
    const tags = [...cell.tags]
    for (const warning of ordered) {
      let inside = false
      try {
        inside = geomContains(warning.geometry, cell.lon, cell.lat)
      } catch {
        inside = false
      }
      if (!inside) continue
      if (warning.phenomena === "SV" && kind === "rain") {
        kind = "thunder"
        if (!tags.includes("severe warning")) tags.push("severe warning")
      }
      if (warning.phenomena === "TO") {
        kind = "tornado"
        if (!tags.includes("tornado warning")) tags.push("tornado warning")
      }
    }
    return kind === cell.kind && tags.length === cell.tags.length ? cell : { ...cell, kind, tags }
  })
}

function buildBanners(alerts: AlertItem[], warnings: Warning[], place: Place): Banner[] {
  const banners: Banner[] = []
  for (const warning of warnings) {
    let inside = false
    try {
      inside = geomContains(warning.geometry, place.lon, place.lat)
    } catch {
      inside = false
    }
    if (!inside) continue
    const until = formatWhen(warning.expires, place.timezone)
    banners.push({
      id: `w-${warning.id}`,
      title: warning.name,
      detail: until ? `Covers your location · until ${until}` : "Covers your location",
      tone: warning.phenomena === "TO" || warning.phenomena === "SV" ? "danger" : "watch",
    })
  }
  for (const alert of alerts) {
    const until = formatWhen(alert.ends, place.timezone)
    banners.push({
      id: `a-${alert.id}`,
      title: alert.event,
      detail: [alert.area, until ? `until ${until}` : ""].filter(Boolean).join(" · "),
      tone: alertTone(alert.event, alert.severity),
    })
  }
  return banners.slice(0, 4)
}

function emptySnapshot(lat: number, lon: number, error: string): Snapshot {
  return {
    fetchedAt: new Date().toISOString(),
    place: { city: "Your area", state: "", radar: "", timezone: "America/Los_Angeles", lat, lon },
    observation: null,
    hourly: null,
    cells: [],
    warnings: [],
    alerts: [],
    banners: [],
    radar: { host: "https://tilecache.rainviewer.com", frames: [] },
    errors: [error],
  }
}

async function buildSnapshot(lat: number, lon: number): Promise<Snapshot> {
  const errors: string[] = []
  const [placeR, cellsR, warnR, radarR] = await Promise.allSettled([
    loadPlace(lat, lon),
    loadCells(),
    loadWarnings(),
    loadRadar(),
  ])

  let place: Place = { city: "Your area", state: "", radar: "", timezone: "America/Los_Angeles", lat, lon }
  let observation: Observation | null = null
  let hourly: Hourly | null = null
  let alerts: AlertItem[] = []
  if (placeR.status === "fulfilled") {
    place = placeR.value.place
    observation = placeR.value.observation
    hourly = placeR.value.hourly
    alerts = placeR.value.alerts
  } else {
    errors.push("Local conditions didn't load")
  }

  let cells: Cell[] = []
  if (cellsR.status === "fulfilled") cells = cellsR.value
  else errors.push("Storm cells didn't load")

  let warnings: Warning[] = []
  if (warnR.status === "fulfilled") warnings = warnR.value
  else errors.push("Warning polygons didn't load")

  if (cells.length && warnings.length) cells = upgradeCells(cells, warnings)

  let radar = { host: "https://tilecache.rainviewer.com", frames: [] as RadarFrame[] }
  if (radarR.status === "fulfilled") radar = radarR.value
  else errors.push("Radar imagery didn't load")

  return {
    fetchedAt: new Date().toISOString(),
    place,
    observation,
    hourly,
    cells,
    warnings,
    alerts,
    banners: buildBanners(alerts, warnings, place),
    radar,
    errors,
  }
}

export const getSnapshot = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const raw = rec(input)
    const lat = Number(raw?.lat)
    const lon = Number(raw?.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error("Need a valid map location")
    }
    return { lat, lon }
  })
  .handler(async ({ data }): Promise<Snapshot> => {
    const key = `${data.lat.toFixed(2)},${data.lon.toFixed(2)}`
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < 60_000) return hit.snap
    try {
      const snap = await buildSnapshot(data.lat, data.lon)
      if (snap.cells.length || snap.radar.frames.length) {
        cache.set(key, { at: Date.now(), snap })
        if (cache.size > 12) {
          const first = cache.keys().next().value
          if (first) cache.delete(first)
        }
      }
      return snap
    } catch {
      return emptySnapshot(data.lat, data.lon, "Weather data didn't load. The map is still here.")
    }
  })
