import { useEffect, useMemo, useState } from "react"
import {
  CloudLightning,
  CloudRain,
  LocateFixed,
  Navigation2,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Snowflake,
  Tornado,
  X,
} from "lucide-react"
import { getSnapshot } from "@/lib/weather-api"
import {
  type Bounds,
  type Cell,
  type Kind,
  type KindFilter,
  KIND_HINT,
  KIND_LABEL,
  KIND_ORDER,
  type Snapshot,
  type Warning,
  compass,
  dbzWord,
  formatClock,
  formatWhen,
  inBounds,
  kindRank,
  knotsToMph,
  milesBetween,
  placeLabel,
  radarTileUrl,
} from "@/lib/storm"
import { type Camera, type FitBox, RadarMap } from "@/components/radar-map"

const KIND_TEXT: Record<Kind, string> = {
  rain: "text-rain",
  thunder: "text-thunder",
  hail: "text-hail",
  tornado: "text-tornado",
}

type Selection = { type: "cell"; id: string } | { type: "warning"; id: string } | null

function KindIcon({ kind, className }: { kind: Kind; className?: string }) {
  const cls = className ?? "size-4"
  if (kind === "tornado") return <Tornado className={cls} />
  if (kind === "hail") return <Snowflake className={cls} />
  if (kind === "thunder") return <CloudLightning className={cls} />
  return <CloudRain className={cls} />
}

function latestPastIndex(frames: Snapshot["radar"]["frames"]): number {
  let index = 0
  frames.forEach((frame, i) => {
    if (!frame.forecast) index = i
  })
  return index
}

function motionLine(cell: Cell): string {
  if (cell.heading == null || cell.speedKt <= 0) return "Motion not tracked"
  const mph = Math.round(knotsToMph(cell.speedKt))
  return `${compass(cell.heading)} ${Math.round(cell.heading)}° · ${cell.speedKt} kt · ${mph} mph`
}

function distanceLabel(miles: number): string {
  if (miles < 10) return `${miles.toFixed(1)} mi`
  return `${Math.round(miles)} mi`
}

export function RadarApp({ initial }: { initial: Snapshot }) {
  const [snap, setSnap] = useState(initial)
  const [frameIndex, setFrameIndex] = useState(() => latestPastIndex(initial.radar.frames))
  const [playing, setPlaying] = useState(false)
  const [radarOn, setRadarOn] = useState(true)
  const [tracksOn, setTracksOn] = useState(true)
  const [warningsOn, setWarningsOn] = useState(true)
  const [cellsOn, setCellsOn] = useState(true)
  const [opacity, setOpacity] = useState(0.72)
  const [filter, setFilter] = useState<KindFilter>("all")
  const [selection, setSelection] = useState<Selection>(null)
  const [bounds, setBounds] = useState<Bounds | null>(null)
  const [sheet, setSheet] = useState(false)
  const [camera, setCamera] = useState<Camera | null>(null)
  const [fit, setFit] = useState<FitBox | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [clock, setClock] = useState<string | null>(null)
  const [bannersOpen, setBannersOpen] = useState(false)

  const place = snap.place
  const tz = place.timezone
  const frames = snap.radar.frames
  const frame = frames[frameIndex] ?? frames[0] ?? null
  const cells = snap.cells

  useEffect(() => {
    setFrameIndex(latestPastIndex(snap.radar.frames))
  }, [snap.fetchedAt, snap.radar.frames])

  useEffect(() => {
    const tick = () => setClock(formatClock(new Date().toISOString(), tz))
    tick()
    const id = window.setInterval(tick, 30000)
    return () => window.clearInterval(id)
  }, [tz])

  useEffect(() => {
    if (!playing || frames.length < 2) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const id = window.setInterval(() => {
      setFrameIndex((current) => (current + 1) % frames.length)
    }, 700)
    return () => window.clearInterval(id)
  }, [playing, frames.length])

  useEffect(() => {
    const id = window.setInterval(() => {
      void refresh(place.lat, place.lon)
    }, 180000)
    return () => window.clearInterval(id)
    // refresh reads the latest coords via the closure of this effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place.lat, place.lon])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelection(null)
        setSheet(false)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  async function refresh(lat = place.lat, lon = place.lon) {
    setBusy(true)
    setNote(null)
    try {
      const next = await getSnapshot({ data: { lat, lon } })
      setSnap(next)
      if (next.errors.length) setNote(next.errors[0] ?? null)
    } catch {
      setNote("Refresh failed. Showing the last update.")
    } finally {
      setBusy(false)
    }
  }

  function locate() {
    setNote(null)
    if (!navigator.geolocation) {
      setCamera({ lat: place.lat, lon: place.lon, zoom: 9, nonce: Date.now() })
      setNote("This browser has no location. Staying on the loaded area.")
      return
    }
    setBusy(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude
        const lon = pos.coords.longitude
        void refresh(lat, lon).then(() => {
          setCamera({ lat, lon, zoom: 9, nonce: Date.now() })
        })
      },
      () => {
        setBusy(false)
        setCamera({ lat: place.lat, lon: place.lon, zoom: 9, nonce: Date.now() })
        setNote("Location was blocked. The map is already centered on your area.")
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 },
    )
  }

  function focusCell(cell: Cell) {
    setSelection({ type: "cell", id: cell.id })
    setCamera({ lat: cell.lat, lon: cell.lon, zoom: 10, nonce: Date.now() })
    setSheet(false)
  }

  function focusWarning(warning: Warning) {
    setSelection({ type: "warning", id: warning.id })
    const center = warningCenter(warning)
    if (center) setCamera({ lat: center.lat, lon: center.lon, zoom: 8, nonce: Date.now() })
    setSheet(false)
  }

  function frameNearby() {
    const pool = filter === "all" ? cells : cells.filter((cell) => cell.kind === filter)
    const nearby = pool.filter((cell) => milesBetween(cell.lat, cell.lon, place.lat, place.lon) <= 120)
    const use = nearby.length ? nearby : pool.slice(0, 8)
    if (!use.length) {
      setNote("No tracked cells of that type right now.")
      return
    }
    setFit({
      west: Math.min(...use.map((cell) => cell.lon)),
      east: Math.max(...use.map((cell) => cell.lon)),
      south: Math.min(...use.map((cell) => cell.lat)),
      north: Math.max(...use.map((cell) => cell.lat)),
      nonce: Date.now(),
    })
  }

  const counts = useMemo(() => {
    const base = { all: cells.length, rain: 0, thunder: 0, hail: 0, tornado: 0 }
    for (const cell of cells) base[cell.kind] += 1
    return base
  }, [cells])

  const scoped = useMemo(() => {
    if (bounds) return cells.filter((cell) => inBounds(cell.lat, cell.lon, bounds))
    return cells.filter((cell) => milesBetween(cell.lat, cell.lon, place.lat, place.lon) <= 90)
  }, [bounds, cells, place.lat, place.lon])

  const filteredScoped = filter === "all" ? scoped : scoped.filter((cell) => cell.kind === filter)
  const usingNearest = filteredScoped.length === 0
  const nearestPool = filter === "all" ? cells : cells.filter((cell) => cell.kind === filter)
  const list = [...(usingNearest ? nearestPool : filteredScoped)]
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || milesOf(a, place) - milesOf(b, place))
    .slice(0, 40)

  const selectedCell = selection?.type === "cell" ? cells.find((cell) => cell.id === selection.id) ?? null : null
  const selectedWarning = selection?.type === "warning" ? snap.warnings.find((w) => w.id === selection.id) ?? null : null

  const tempF = snap.observation?.tempF ?? snap.hourly?.tempF
  const sky = snap.observation?.text || snap.hourly?.forecast || "Waiting on conditions"
  const wind =
    snap.observation?.windMph != null
      ? `${snap.observation.windMph} mph${snap.observation.windFrom != null ? ` from ${compass(snap.observation.windFrom)}` : ""}`
      : snap.hourly
        ? `${snap.hourly.wind} ${snap.hourly.windDir}`.trim()
        : null
  const pop = snap.hourly?.pop
  const radarUrl = frame ? radarTileUrl(snap.radar.host, frame.path) : null
  const frameLabel = frame ? formatClock(new Date(frame.time * 1000).toISOString(), tz) : "—"
  const banners = bannersOpen ? snap.banners : snap.banners.slice(0, 1)

  const panel = (
    <div className="flex flex-col gap-4">
      <section className="rounded-lg border border-line bg-surface p-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs tracking-widest text-muted">NOW</p>
            <p className="font-mono text-3xl leading-none tabular-nums">
              {tempF == null ? "—" : tempF}
              <span className="text-lg text-muted">°</span>
            </p>
          </div>
          <p className="max-w-40 text-right text-sm leading-5">{sky}</p>
        </div>
        <p className="mt-3 text-sm">
          {wind ?? "Wind updating"}
          {pop != null ? <span className="text-muted"> · rain chance {pop}%</span> : null}
        </p>
        <p className="mt-1 font-mono text-xs text-muted">
          {snap.observation?.station ? `${snap.observation.station} · ` : ""}
          {formatWhen(snap.observation?.time ?? snap.fetchedAt, tz)}
          {place.radar ? ` · radar ${place.radar}` : ""}
        </p>
      </section>

      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="text-xs tracking-widest text-muted">CELL TYPE</h2>
          <button type="button" className="text-xs text-signal" onClick={frameNearby}>
            Frame nearby
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <FilterButton active={filter === "all"} onClick={() => setFilter("all")} label="All" count={counts.all} wide />
          {KIND_ORDER.map((kind) => (
            <FilterButton
              key={kind}
              active={filter === kind}
              onClick={() => setFilter(kind)}
              label={KIND_LABEL[kind]}
              count={counts[kind]}
              kind={kind}
            />
          ))}
        </div>
      </div>

      <p className="text-xs leading-5 text-muted">
        <span className="text-rain">Rain</span> is a plain echo. <span className="text-thunder">Thunder</span> is a mesocyclone or 50+ dBZ.{" "}
        <span className="text-hail">Hail</span> is probability or size. <span className="text-tornado">Tornado</span> is a vortex signature or a warning polygon. Arrows point where the cell is headed.
      </p>

      {selectedCell ? (
        <CellDetail cell={selectedCell} place={place} onClose={() => setSelection(null)} />
      ) : null}
      {selectedWarning ? (
        <WarningDetail warning={selectedWarning} tz={tz} onClose={() => setSelection(null)} />
      ) : null}

      <div>
        <h2 className="text-xs tracking-widest text-muted">
          {usingNearest ? "NEAREST" : bounds ? "IN VIEW" : "NEARBY"} · {list.length}
        </h2>
        {usingNearest ? (
          <p className="mt-1 text-xs text-muted">
            {filter === "all" ? "Nothing tracked in this view." : `No ${KIND_LABEL[filter].toLowerCase()} in this view.`}{" "}
            Showing the closest matches.
          </p>
        ) : null}
        <ul className="mt-2 space-y-2">
          {list.length === 0 ? <li className="text-sm text-muted">No cells on the radar feed right now.</li> : null}
          {list.map((cell) => (
            <li key={cell.id}>
              <button
                type="button"
                onClick={() => focusCell(cell)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-md border px-3 py-2 text-left ${
                  selectedCell?.id === cell.id ? "border-signal bg-raised" : "border-line bg-surface"
                }`}
              >
                <span className={`grid size-9 shrink-0 place-items-center rounded-full border border-line ${KIND_TEXT[cell.kind]}`}>
                  <KindIcon kind={cell.kind} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="font-medium">{KIND_LABEL[cell.kind]}</span>
                    <span className="font-mono text-xs text-muted tabular-nums">{distanceLabel(milesOf(cell, place))}</span>
                  </span>
                  <span className="block truncate font-mono text-xs text-muted">
                    {cell.site} {cell.stormId} · {cell.dbz} dBZ ·{" "}
                    {cell.heading == null ? "no motion" : compass(cell.heading)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-xs tracking-widest text-muted">LAYERS</legend>
        <div className="grid grid-cols-2 gap-2">
          <Toggle on={radarOn} set={setRadarOn} label="Radar" />
          <Toggle on={cellsOn} set={setCellsOn} label="Cells" />
          <Toggle on={tracksOn} set={setTracksOn} label="Tracks" />
          <Toggle on={warningsOn} set={setWarningsOn} label="Warnings" />
        </div>
        <label className="block text-xs text-muted">
          Radar opacity
          <span className="float-right font-mono tabular-nums">{Math.round(opacity * 100)}%</span>
          <input
            className="mt-1"
            type="range"
            min={0.15}
            max={0.95}
            step={0.05}
            value={opacity}
            aria-label="Radar opacity"
            onChange={(event) => setOpacity(Number(event.target.value))}
          />
        </label>
      </fieldset>

      {snap.warnings.length ? (
        <div>
          <h2 className="text-xs tracking-widest text-muted">WARNINGS</h2>
          <ul className="mt-2 space-y-2">
            {snap.warnings.slice(0, 6).map((warning) => (
              <li key={warning.id}>
                <button
                  type="button"
                  onClick={() => focusWarning(warning)}
                  className={`w-full rounded-md border px-3 py-2 text-left text-sm ${
                    selectedWarning?.id === warning.id ? "border-signal bg-raised" : "border-line bg-surface"
                  }`}
                >
                  <span className="block font-medium">{warning.name}</span>
                  <span className="font-mono text-xs text-muted">
                    {warning.wfo}
                    {warning.expires ? ` · until ${formatWhen(warning.expires, tz)}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="text-xs leading-5 text-muted">
        NEXRAD cells via Iowa State. Radar imagery RainViewer. Conditions and alerts National Weather Service.
      </p>
    </div>
  )

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-bg text-fg">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-2 lg:px-4">
        <div className="flex items-center gap-2">
          <Radar className="size-5 text-signal" aria-hidden />
          <h1 className="font-mono text-sm tracking-widest">SQUALL</h1>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{placeLabel(place)}</p>
          <p className="truncate font-mono text-xs text-muted">
            {tempF == null ? sky : `${tempF}° · ${sky}`}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="flex items-center justify-end gap-2 font-mono text-xs tracking-widest text-signal">
            <span className="live-dot" aria-hidden />
            LIVE
          </p>
          <p className="font-mono text-xs text-muted tabular-nums">{clock ?? "—"}</p>
        </div>
        <button
          type="button"
          className="grid size-11 place-items-center rounded-md border border-line bg-surface"
          onClick={() => void refresh()}
          aria-label="Refresh radar"
        >
          <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} />
        </button>
      </header>

      {banners.length ? (
        <div className="shrink-0 border-b border-line">
          {banners.map((banner) => (
            <div
              key={banner.id}
              className={`border-l-4 px-3 py-2 ${
                banner.tone === "danger" ? "border-tornado" : banner.tone === "watch" ? "border-thunder" : "border-line"
              }`}
            >
              <p className="truncate text-sm font-medium">{banner.title}</p>
              <p className="truncate text-xs text-muted">{banner.detail}</p>
            </div>
          ))}
          {snap.banners.length > 1 ? (
            <button
              type="button"
              className="px-3 py-2 text-xs text-signal"
              onClick={() => setBannersOpen((open) => !open)}
            >
              {bannersOpen ? "Show less" : `${snap.banners.length - 1} more alert${snap.banners.length - 1 === 1 ? "" : "s"}`}
            </button>
          ) : null}
        </div>
      ) : null}

      {note || snap.errors[0] ? (
        <p className="shrink-0 border-b border-line px-3 py-2 text-xs text-muted">{note || snap.errors[0]}</p>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-80 shrink-0 overflow-y-auto border-r border-line p-3 lg:block">{panel}</aside>
        <div className="relative min-w-0 flex-1">
          <RadarMap
            home={{ lat: place.lat, lon: place.lon }}
            camera={camera}
            fit={fit}
            cells={cells}
            warnings={snap.warnings}
            radarUrl={radarUrl}
            radarOn={radarOn}
            tracksOn={tracksOn}
            warningsOn={warningsOn}
            cellsOn={cellsOn}
            opacity={opacity}
            selectedCellId={selectedCell?.id ?? null}
            selectedWarningId={selectedWarning?.id ?? null}
            onSelectCell={(id) => setSelection({ type: "cell", id })}
            onSelectWarning={(id) => setSelection({ type: "warning", id })}
            onClear={() => setSelection(null)}
            onBounds={setBounds}
          />

          <div className="absolute right-3 top-3 z-20 flex flex-col gap-2">
            <button
              type="button"
              className="grid size-11 place-items-center rounded-md border border-line bg-surface"
              onClick={locate}
              aria-label="Use my location"
            >
              <LocateFixed className="size-4" />
            </button>
            <button
              type="button"
              className="grid h-11 place-items-center rounded-md border border-line bg-surface px-3 text-xs tracking-widest lg:hidden"
              onClick={() => setSheet(true)}
            >
              CELLS
            </button>
          </div>

          <div className="pointer-events-none absolute inset-x-2 bottom-2 z-20 flex flex-col gap-2 lg:inset-x-4 lg:items-start">
            <div className="pointer-events-auto flex flex-nowrap gap-2 overflow-x-auto lg:hidden">
              {list.slice(0, 8).map((cell) => (
                <button
                  key={cell.id}
                  type="button"
                  onClick={() => focusCell(cell)}
                  className={`flex h-11 shrink-0 items-center gap-2 rounded-full border px-3 text-sm ${
                    selectedCell?.id === cell.id ? "border-signal bg-raised" : "border-line bg-surface"
                  }`}
                >
                  <span className={KIND_TEXT[cell.kind]}>
                    <KindIcon kind={cell.kind} />
                  </span>
                  {KIND_LABEL[cell.kind]}
                  <span className="font-mono text-xs text-muted">{distanceLabel(milesOf(cell, place))}</span>
                </button>
              ))}
            </div>

            {selectedCell ? (
              <div className="pointer-events-auto max-h-72 overflow-y-auto lg:hidden">
                <CellDetail cell={selectedCell} place={place} onClose={() => setSelection(null)} />
              </div>
            ) : null}

            <div className="pointer-events-auto w-full max-w-lg rounded-lg border border-line bg-surface p-2">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className="flex h-11 shrink-0 items-center gap-2 rounded-md bg-signal px-3 text-xs font-medium tracking-widest text-bg"
                  onClick={() => setPlaying((value) => !value)}
                  aria-pressed={playing}
                  aria-label={playing ? "Pause radar loop" : "Play radar loop"}
                >
                  {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                  {playing ? "PAUSE" : "PLAY"}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-mono text-sm tabular-nums">{frameLabel}</p>
                    <p className="text-xs tracking-widest text-muted">{frame?.forecast ? "FORECAST" : "OBSERVED"}</p>
                  </div>
                  <input
                    className="mt-1"
                    type="range"
                    min={0}
                    max={Math.max(0, frames.length - 1)}
                    step={1}
                    value={Math.min(frameIndex, Math.max(0, frames.length - 1))}
                    disabled={frames.length === 0}
                    aria-label="Radar time"
                    aria-valuetext={frameLabel}
                    onChange={(event) => {
                      setPlaying(false)
                      setFrameIndex(Number(event.target.value))
                    }}
                  />
                </div>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <label className="w-14 shrink-0 text-xs tracking-widest text-muted" htmlFor="radar-opacity">
                  Opacity
                </label>
                <input
                  id="radar-opacity"
                  type="range"
                  min={0.15}
                  max={0.95}
                  step={0.05}
                  value={opacity}
                  aria-label="Radar opacity"
                  onChange={(event) => setOpacity(Number(event.target.value))}
                />
                <span className="w-8 shrink-0 text-right font-mono text-xs text-muted tabular-nums">
                  {Math.round(opacity * 100)}%
                </span>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <div className="radar-scale h-1.5 flex-1 rounded-full" />
                <p className="font-mono text-xs text-muted">light to extreme</p>
              </div>
            </div>
          </div>

          {sheet ? (
            <div className="absolute inset-0 z-30 overflow-y-auto bg-bg p-3 lg:hidden">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-mono text-sm tracking-widest">CELLS</h2>
                <button
                  type="button"
                  className="grid size-11 place-items-center rounded-md border border-line"
                  onClick={() => setSheet(false)}
                  aria-label="Close cell list"
                >
                  <X className="size-4" />
                </button>
              </div>
              {panel}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function milesOf(cell: Cell, place: { lat: number; lon: number }): number {
  return milesBetween(cell.lat, cell.lon, place.lat, place.lon)
}

function warningCenter(warning: Warning): { lat: number; lon: number } | null {
  const ring = warning.geometry.type === "Polygon" ? warning.geometry.coordinates[0] : warning.geometry.coordinates[0]?.[0]
  if (!ring?.length) return null
  let lon = 0
  let lat = 0
  let n = 0
  for (const pair of ring) {
    if (typeof pair[0] !== "number" || typeof pair[1] !== "number") continue
    lon += pair[0]
    lat += pair[1]
    n += 1
  }
  if (!n) return null
  return { lon: lon / n, lat: lat / n }
}

function FilterButton({
  active,
  onClick,
  label,
  count,
  kind,
  wide,
}: {
  active: boolean
  onClick: () => void
  label: string
  count: number
  kind?: Kind
  wide?: boolean
}) {
  const activeClass = !active
    ? "border-line bg-raised text-fg"
    : kind === "thunder"
      ? "border-thunder bg-thunder text-bg"
      : kind === "hail"
        ? "border-hail bg-hail text-bg"
        : kind === "tornado"
          ? "border-tornado bg-tornado text-bg"
          : kind === "rain"
            ? "border-rain bg-rain text-bg"
            : "border-fg bg-fg text-bg"
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex min-h-11 items-center justify-between rounded-md border px-3 text-sm ${wide ? "col-span-2" : ""} ${activeClass}`}
    >
      <span>{label}</span>
      <span className="font-mono text-xs tabular-nums">{count}</span>
    </button>
  )
}

function Toggle({ on, set, label }: { on: boolean; set: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => set(!on)}
      className={`min-h-11 rounded-md border px-3 text-sm ${on ? "border-signal bg-raised text-fg" : "border-line bg-surface text-muted"}`}
    >
      {label}
    </button>
  )
}

function CellDetail({
  cell,
  place,
  onClose,
}: {
  cell: Cell
  place: Snapshot["place"]
  onClose: () => void
}) {
  const miles = [15, 30, 60].map((minutes) => {
    const mi = cell.speedKt * 1.15078 * (minutes / 60)
    return { minutes, mi }
  })
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className={`text-xs tracking-widest ${KIND_TEXT[cell.kind]}`}>{KIND_LABEL[cell.kind]}</p>
          <h3 className="font-mono text-lg">
            {cell.site} {cell.stormId}
          </h3>
        </div>
        <button type="button" className="grid size-11 place-items-center rounded-md border border-line" onClick={onClose} aria-label="Close cell">
          <X className="size-4" />
        </button>
      </div>
      <p className="mt-1 text-sm text-muted">{cell.tags.join(" · ") || KIND_HINT[cell.kind]}</p>

      <div className="mt-3 flex items-center gap-3">
        <div className="relative grid size-16 shrink-0 place-items-center rounded-full border border-line">
          <span className="absolute top-1 text-xs text-muted">N</span>
          {cell.heading == null ? (
            <span className="font-mono text-xs text-muted">—</span>
          ) : (
            <Navigation2 className="size-6 text-signal" style={{ transform: `rotate(${cell.heading}deg)` }} aria-hidden />
          )}
        </div>
        <div>
          <p className="text-xs tracking-widest text-muted">MOVING TOWARD</p>
          <p className="font-mono text-sm tabular-nums">{motionLine(cell)}</p>
          <p className="text-xs text-muted">{distanceLabel(milesOf(cell, place))} from you</p>
        </div>
      </div>

      {cell.heading != null ? (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {miles.map((step) => (
            <div key={step.minutes} className="rounded-md border border-line bg-raised px-2 py-2">
              <p className="text-xs text-muted">{step.minutes} min</p>
              <p className="font-mono text-sm tabular-nums">{step.mi < 10 ? step.mi.toFixed(1) : Math.round(step.mi)} mi</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted">This cell is on radar, but the scan did not include a motion vector.</p>
      )}

      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
        <Stat label="Reflectivity" value={`${cell.dbz} dBZ · ${dbzWord(cell.dbz)}`} />
        <Stat label="Echo top" value={`${cell.topKm.toFixed(1)} km`} />
        <Stat label="Hail" value={`${cell.poh}% · ${cell.hailIn.toFixed(2)} in`} />
        <Stat label="Severe hail" value={`${cell.posh}%`} />
        <Stat label="Rotation" value={cell.meso === "NONE" ? "None" : `Meso ${cell.meso}`} />
        <Stat label="Tornado vortex" value={cell.tvs === "NONE" ? "None" : cell.tvs} />
        <Stat label="Seen" value={formatWhen(cell.valid, place.timezone) ?? "—"} />
        <Stat label="VIL" value={String(cell.vil)} />
      </dl>
    </section>
  )
}

function WarningDetail({ warning, tz, onClose }: { warning: Warning; tz: string; onClose: () => void }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs tracking-widest text-muted">WARNING</p>
          <h3 className="text-lg leading-snug">{warning.name}</h3>
        </div>
        <button type="button" className="grid size-11 place-items-center rounded-md border border-line" onClick={onClose} aria-label="Close warning">
          <X className="size-4" />
        </button>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
        <Stat label="Office" value={warning.wfo || "—"} />
        <Stat label="Until" value={formatWhen(warning.expires, tz) ?? "—"} />
        {warning.tornado ? <Stat label="Tornado" value={warning.tornado} /> : null}
        {warning.hail ? <Stat label="Hail tag" value={warning.hail} /> : null}
        {warning.wind ? <Stat label="Wind tag" value={warning.wind} /> : null}
        {warning.emergency ? <Stat label="Emergency" value="Yes" /> : null}
        {warning.pds ? <Stat label="PDS" value="Yes" /> : null}
      </dl>
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-mono text-sm tabular-nums">{value}</dd>
    </div>
  )
}
