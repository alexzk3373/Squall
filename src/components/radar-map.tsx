import { useEffect, useRef, useState } from "react"
import "leaflet/dist/leaflet.css"
import type { GeoJSON as GeoJSONLayer, LayerGroup, Map as LeafletMap, Marker, TileLayer } from "leaflet"
import {
  type Bounds,
  type Cell,
  KIND_COLOR,
  KIND_LABEL,
  type Kind,
  type Warning,
  project,
  radarTileUrl,
  warningColor,
} from "@/lib/storm"

export type Camera = { lat: number; lon: number; zoom?: number; nonce: number }
export type FitBox = { west: number; south: number; east: number; north: number; nonce: number }

type Props = {
  home: { lat: number; lon: number }
  camera: Camera | null
  fit: FitBox | null
  cells: Cell[]
  warnings: Warning[]
  radarUrl: string | null
  radarOn: boolean
  tracksOn: boolean
  warningsOn: boolean
  cellsOn: boolean
  opacity: number
  selectedCellId: string | null
  selectedWarningId: string | null
  onSelectCell: (id: string) => void
  onSelectWarning: (id: string) => void
  onClear: () => void
  onBounds: (bounds: Bounds) => void
}

function markerHtml(cell: Cell, selected: boolean): string {
  const kind = cell.kind
  const selectedClass = selected ? " is-selected" : ""
  const arrow =
    cell.heading == null
      ? ""
      : `<div class="cell-arrow-wrap" style="transform:rotate(${cell.heading}deg)"><i class="cell-arrow kind-${kind}"></i></div>`
  return `<div class="cell-mark kind-${kind}${selectedClass}">${arrow}<div class="cell-dot kind-${kind}${selectedClass}"></div></div>`
}

export function RadarMap(props: Props) {
  const {
    home,
    camera,
    fit,
    cells,
    warnings,
    radarUrl,
    radarOn,
    tracksOn,
    warningsOn,
    cellsOn,
    opacity,
    selectedCellId,
    selectedWarningId,
    onSelectCell,
    onSelectWarning,
    onClear,
    onBounds,
  } = props

  const hostRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<LeafletMap | null>(null)
  const radarRef = useRef<TileLayer | null>(null)
  const cellsRef = useRef<LayerGroup | null>(null)
  const tracksRef = useRef<LayerGroup | null>(null)
  const warnRef = useRef<GeoJSONLayer | null>(null)
  const youRef = useRef<Marker | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [viewTick, setViewTick] = useState(0)
  const cb = useRef({ onSelectCell, onSelectWarning, onClear, onBounds })
  cb.current = { onSelectCell, onSelectWarning, onClear, onBounds }
  const seenCamera = useRef<number | null>(null)
  const seenFit = useRef<number | null>(null)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    let dead = false
    let map: LeafletMap | null = null

    ;(async () => {
      const mod = await import("leaflet")
      const L = mod.default ?? mod
      if (dead || !hostRef.current) return
      map = L.map(hostRef.current, {
        zoomControl: true,
        attributionControl: true,
        minZoom: 4,
        maxZoom: 14,
        zoomSnap: 0.25,
      }).setView([home.lat, home.lon], 9)
      mapRef.current = map

      L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
        {
          maxZoom: 16,
          attribution: "&copy; Esri, HERE, Garmin, &copy; OpenStreetMap",
          zIndex: 1,
        },
      ).addTo(map)

      L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
        {
          maxZoom: 16,
          zIndex: 2,
        },
      ).addTo(map)

      radarRef.current = L.tileLayer("", {
        opacity,
        maxNativeZoom: 7,
        maxZoom: 14,
        attribution: "Radar &copy; RainViewer",
        zIndex: 3,
      }).addTo(map)

      warnRef.current = L.geoJSON(undefined, {
        style: (feature) => {
          const color = String(feature?.properties?.color ?? "#8ea0b3")
          const selected = Boolean(feature?.properties?.selected)
          return {
            color,
            weight: selected ? 3.5 : 1.5,
            opacity: 0.95,
            fillColor: color,
            fillOpacity: selected ? 0.22 : 0.1,
          }
        },
        onEachFeature: (feature, layer) => {
          layer.on("click", (event) => {
            L.DomEvent.stopPropagation(event)
            const id = feature.properties?.id
            if (typeof id === "string") cb.current.onSelectWarning(id)
          })
        },
      }).addTo(map)

      tracksRef.current = L.layerGroup().addTo(map)
      cellsRef.current = L.layerGroup().addTo(map)

      youRef.current = L.marker([home.lat, home.lon], {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: "you-icon",
          html: `<div class="you-pin" title="Your location"></div>`,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        }),
        zIndexOffset: 800,
      }).addTo(map)
      youRef.current.getElement()?.setAttribute("title", "Your location")

      const report = () => {
        const b = map?.getBounds()
        if (!b) return
        cb.current.onBounds({
          west: b.getWest(),
          south: b.getSouth(),
          east: b.getEast(),
          north: b.getNorth(),
        })
      }
      map.on("moveend", () => {
        report()
        setViewTick((tick) => tick + 1)
      })
      map.on("click", () => cb.current.onClear())
      report()
      setMapReady(true)
    })().catch(() => {
      if (!dead && hostRef.current) {
        hostRef.current.dataset.mapError = "1"
      }
    })

    const node = el
    const observer = new ResizeObserver(() => map?.invalidateSize())
    observer.observe(node)

    return () => {
      dead = true
      observer.disconnect()
      map?.remove()
      mapRef.current = null
      radarRef.current = null
      cellsRef.current = null
      tracksRef.current = null
      warnRef.current = null
      setMapReady(false)
    }
    // Mount once. Home is the initial center only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    youRef.current?.setLatLng([home.lat, home.lon])
  }, [home.lat, home.lon, mapReady])

  useEffect(() => {
    const map = mapRef.current
    const layer = radarRef.current
    if (!map || !mapReady || !layer) return
    if (radarUrl) layer.setUrl(radarUrl)
    layer.setOpacity(radarOn ? opacity : 0)
  }, [radarUrl, radarOn, opacity, mapReady])

  useEffect(() => {
    const map = mapRef.current
    const group = warnRef.current
    if (!map || !mapReady || !group) return
    let dead = false
    ;(async () => {
      const mod = await import("leaflet")
      if (dead) return
      const L = mod.default ?? mod
      group.clearLayers()
      if (!warningsOn || warnings.length === 0) return
      const fc = {
        type: "FeatureCollection" as const,
        features: warnings.map((warning) => ({
          type: "Feature" as const,
          properties: {
            id: warning.id,
            name: warning.name,
            color: warningColor(warning.phenomena),
            selected: warning.id === selectedWarningId,
          },
          geometry: warning.geometry,
        })),
      }
      group.addData(fc as never)
      group.setStyle((feature) => {
        const color = String(feature?.properties?.color ?? "#8ea0b3")
        const selected = Boolean(feature?.properties?.selected)
        return {
          color,
          weight: selected ? 3.5 : 1.5,
          opacity: 0.95,
          fillColor: color,
          fillOpacity: selected ? 0.22 : 0.1,
        }
      })
    })()
    return () => {
      dead = true
    }
  }, [warnings, warningsOn, selectedWarningId, mapReady])

  useEffect(() => {
    const map = mapRef.current
    const group = cellsRef.current
    const tracks = tracksRef.current
    if (!map || !mapReady || !group || !tracks) return
    let dead = false
    ;(async () => {
      const mod = await import("leaflet")
      if (dead) return
      const L = mod.default ?? mod
      group.clearLayers()
      tracks.clearLayers()
      if (!cellsOn) return

      const bounds = map.getBounds().pad(0.35)
      const visible = cells.filter((cell) => bounds.contains([cell.lat, cell.lon]))
      const ranked = [...visible].sort((a, b) => rank(a.kind) - rank(b.kind) || b.dbz - a.dbz)
      const severe = ranked.filter((cell) => cell.kind !== "rain")
      const rain = ranked.filter((cell) => cell.kind === "rain")
      const shown = [...severe, ...rain].slice(0, 70)

      for (const cell of shown) {
        const selected = cell.id === selectedCellId
        const marker = L.marker([cell.lat, cell.lon], {
          icon: L.divIcon({
            className: "cell-icon",
            html: markerHtml(cell, selected),
            iconSize: [88, 88],
            iconAnchor: [44, 44],
          }),
          zIndexOffset: selected ? 600 : cell.kind === "rain" ? 100 : 300,
          title: `${KIND_LABEL[cell.kind]} ${cell.site} ${cell.stormId}`,
        })
        marker.on("click", (event) => {
          L.DomEvent.stopPropagation(event)
          cb.current.onSelectCell(cell.id)
        })
        marker.addTo(group)
      }

      if (!tracksOn) return
      const selected = cells.find((cell) => cell.id === selectedCellId)
      const movers = selected?.heading != null ? [selected] : []
      for (const cell of movers) {
        if (cell.heading == null || cell.speedKt <= 0) continue
        const color = KIND_COLOR[cell.kind]
        const points: [number, number][] = [[cell.lat, cell.lon]]
        for (const minutes of [15, 30, 60]) {
          const km = cell.speedKt * 1.852 * (minutes / 60)
          const next = project(cell.lat, cell.lon, cell.heading, km)
          points.push([next.lat, next.lon])
          L.circleMarker([next.lat, next.lon], {
            radius: 4,
            color,
            weight: 2,
            fillColor: "#07090c",
            fillOpacity: 1,
          })
            .bindTooltip(`${minutes} min`, { permanent: true, direction: "right", className: "track-tip" })
            .addTo(tracks)
        }
        L.polyline(points, { color, weight: 2, dashArray: "5 7", opacity: 0.95 }).addTo(tracks)
      }
    })()
    return () => {
      dead = true
    }
  }, [cells, cellsOn, tracksOn, selectedCellId, mapReady, viewTick])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !camera) return
    if (seenCamera.current === camera.nonce) return
    seenCamera.current = camera.nonce
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    map.flyTo([camera.lat, camera.lon], camera.zoom ?? Math.max(map.getZoom(), 9), {
      duration: reduced ? 0 : 0.8,
    })
  }, [camera, mapReady])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !fit) return
    if (seenFit.current === fit.nonce) return
    seenFit.current = fit.nonce
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    map.flyToBounds(
      [
        [fit.south, fit.west],
        [fit.north, fit.east],
      ],
      { padding: [36, 36], maxZoom: 10, duration: reduced ? 0 : 0.8 },
    )
  }, [fit, mapReady])

  return <div ref={hostRef} className="radar-host absolute inset-0" />
}

function rank(kind: Kind): number {
  if (kind === "tornado") return 0
  if (kind === "hail") return 1
  if (kind === "thunder") return 2
  return 3
}
