"use client";

import { useEffect, useRef, useState } from "react";
import type { LayerGroup, Map as LeafletMap, Marker, Polyline } from "leaflet";
import "leaflet/dist/leaflet.css";

import { positionAlongTrail, supportInmateDrawing, supportStoredLabel, trailUntil } from "@/lib/support-clock";
import { vehicleMarkHtml, VEHICLE_MARK } from "@/components/operations/vehicle-mark";

type TrackPoint = {
  id: string;
  recordedAt?: string;
  zone: "WATCH" | "VIOLATION" | "OUTSIDE";
  victim: { latitude: number; longitude: number };
  inmate: { latitude: number; longitude: number };
};

const VICTIM_DOT = "#2563EB";

function pathColor(zone: TrackPoint["zone"]) {
  if (zone === "VIOLATION") return "#C62828";
  if (zone === "OUTSIDE") return "#6B7280";
  return "#C47E00";
}

type LatLng = { latitude: number; longitude: number; recordedAt?: string };

export type ReportSupport = {
  officers: Array<{ id: string; name: string; points: LatLng[] }>;
  inmate: LatLng[];
};


type TrackingMapProps = {
  points: TrackPoint[];
  selectedId: string | null;
  playing?: boolean;
  speed?: number;
  support?: ReportSupport | null;
  onCheckpoint?: (id: string) => void;
  onPlaybackEnd?: () => void;
};

const SEGMENT_MS = 1400;

function mix(from: LatLng, to: LatLng, t: number): [number, number] {
  return [
    from.latitude + (to.latitude - from.latitude) * t,
    from.longitude + (to.longitude - from.longitude) * t,
  ];
}

function dot(color: string) {
  return `<span style="display:block;width:14px;height:14px;border-radius:999px;background:${color};border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.2)"></span>`;
}

function vehicleIcon(L: typeof import("leaflet")) {
  const { width, height } = VEHICLE_MARK;
  return L.divIcon({
    className: "",
    iconSize: [width, height],
    iconAnchor: [width / 2, height / 2],
    html: vehicleMarkHtml(),
  });
}

function selectedMoment(points: TrackPoint[], selectedId: string | null) {
  const selected =
    points.find((point) => point.id === selectedId) ?? points[points.length - 1] ?? null;
  if (!selected?.recordedAt) return null;
  const at = Date.parse(selected.recordedAt);
  return Number.isFinite(at) ? at : null;
}

function momentAt(from: TrackPoint, to: TrackPoint, t: number) {
  const start = Date.parse(from.recordedAt ?? "");
  const end = Date.parse(to.recordedAt ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return start + (end - start) * t;
}

function placeOfficers(
  L: typeof import("leaflet"),
  group: LayerGroup,
  markers: Map<string, Marker>,
  trails: Map<string, Polyline> | null,
  support: ReportSupport | null,
  at: number | null,
) {
  const seen = new Set<string>();
  for (const officer of support?.officers ?? []) {
    const pose = positionAlongTrail(officer.points, at);
    const held = markers.get(officer.id);
    if (!pose) {
      held?.remove();
      markers.delete(officer.id);
    } else {
      seen.add(officer.id);
      const latlng: [number, number] = [pose.latitude, pose.longitude];
      const label = supportStoredLabel(
        officer.name,
        pose.recordedAt ?? officer.points.at(-1)?.recordedAt,
      );
      if (held) {
        held.setLatLng(latlng);
        held.setTooltipContent(label);
      } else {
        markers.set(
          officer.id,
          L.marker(latlng, { icon: vehicleIcon(L), zIndexOffset: 600 })
            .bindTooltip(label, { direction: "top", offset: [0, -14] })
            .addTo(group),
        );
      }
    }
    if (!trails) continue;
    const path = trailUntil(officer.points, at).map(
      (point) => [point.latitude, point.longitude] as [number, number],
    );
    const line = trails.get(officer.id);
    if (path.length < 2) {
      line?.setLatLngs([]);
      continue;
    }
    if (line) {
      line.setLatLngs(path);
      continue;
    }
    trails.set(
      officer.id,
      L.polyline(path, { color: "#0F766E", weight: 4, opacity: 0.9 }).addTo(group),
    );
  }
  for (const [id, marker] of markers) {
    if (seen.has(id)) continue;
    marker.remove();
    markers.delete(id);
  }
  if (!trails) return;
  for (const [id, line] of trails) {
    if (support?.officers.some((officer) => officer.id === id)) continue;
    line.remove();
    trails.delete(id);
  }
}

export function TrackingMap({
  points,
  selectedId,
  playing = false,
  speed = 1,
  support = null,
  onCheckpoint,
  onPlaybackEnd,
}: TrackingMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const layersRef = useRef<LayerGroup | null>(null);
  const supportRef = useRef<LayerGroup | null>(null);
  const officersRef = useRef<LayerGroup | null>(null);
  const officerMarkersRef = useRef<Map<string, Marker>>(new Map());
  const officerTrailsRef = useRef<Map<string, Polyline>>(new Map());
  const supportDataRef = useRef(support);
  const fittedKeyRef = useRef("");
  const [mapReady, setMapReady] = useState(false);
  const playingRef = useRef(playing);
  const selectedIdRef = useRef(selectedId);
  const speedRef = useRef(speed);
  const onCheckpointRef = useRef(onCheckpoint);
  const onPlaybackEndRef = useRef(onPlaybackEnd);
  playingRef.current = playing;
  supportDataRef.current = support;
  selectedIdRef.current = selectedId;
  speedRef.current = speed;
  onCheckpointRef.current = onCheckpoint;
  onPlaybackEndRef.current = onPlaybackEnd;

  useEffect(() => {
    let cancelled = false;

    const officerMarkers = officerMarkersRef.current;
    const officerTrails = officerTrailsRef.current;

    void (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !containerRef.current || mapRef.current) return;

      const map = L.map(containerRef.current, {
        zoomControl: true,
        attributionControl: true,
      }).setView([-16.6869, -49.2648], 13);

      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap",
        maxZoom: 19,
      }).addTo(map);

      layersRef.current = L.layerGroup().addTo(map);
      supportRef.current = L.layerGroup().addTo(map);
      officersRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      setMapReady(true);
    })();

    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      layersRef.current = null;
      supportRef.current = null;
      officersRef.current = null;
      officerMarkers.clear();
      for (const line of officerTrails.values()) line.remove();
      officerTrails.clear();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!mapReady || !map || !layers || playing) return;

    void import("leaflet").then(({ default: L }) => {
      if (playingRef.current) return;
      layers.clearLayers();
      const bounds: [number, number][] = [];
      const selected =
        points.find((point) => point.id === selectedId) ??
        points[points.length - 1] ??
        null;

      for (let index = 1; index < points.length; index += 1) {
        const previous = points[index - 1];
        const current = points[index];
        const color = pathColor(current.zone);
        L.polyline(
          [
            [previous.inmate.latitude, previous.inmate.longitude],
            [current.inmate.latitude, current.inmate.longitude],
          ],
          { color, weight: 3, opacity: 0.9 },
        ).addTo(layers);
        L.polyline(
          [
            [previous.victim.latitude, previous.victim.longitude],
            [current.victim.latitude, current.victim.longitude],
          ],
          { color, weight: 3, opacity: 0.9 },
        ).addTo(layers);
      }

      if (selected) {
        const victim: [number, number] = [
          selected.victim.latitude,
          selected.victim.longitude,
        ];
        const inmate: [number, number] = [
          selected.inmate.latitude,
          selected.inmate.longitude,
        ];
        const inmateColor = pathColor(selected.zone);
        L.marker(victim, {
          icon: L.divIcon({
            className: "",
            iconSize: [14, 14],
            iconAnchor: [7, 7],
            html: dot(VICTIM_DOT),
          }),
        })
          .addTo(layers)
          .bindTooltip("Vítima", { direction: "top" });
        L.marker(inmate, {
          icon: L.divIcon({
            className: "",
            iconSize: [14, 14],
            iconAnchor: [7, 7],
            html: dot(inmateColor),
          }),
        })
          .addTo(layers)
          .bindTooltip("Preso", { direction: "top" });
      }

      for (const point of points) {
        bounds.push(
          [point.victim.latitude, point.victim.longitude],
          [point.inmate.latitude, point.inmate.longitude],
        );
      }
      for (const officer of support?.officers ?? []) {
        for (const point of officer.points) {
          bounds.push([point.latitude, point.longitude]);
        }
      }
      for (const point of support?.inmate ?? []) {
        bounds.push([point.latitude, point.longitude]);
      }

      const fitKey = `${points.map((point) => point.id).join(",")}|${support ? "apoio" : ""}`;
      if (bounds.length > 0 && fittedKeyRef.current !== fitKey) {
        map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
        fittedKeyRef.current = fitKey;
      } else if (selected) {
        map.panTo([selected.inmate.latitude, selected.inmate.longitude]);
      }
      window.setTimeout(() => map.invalidateSize(), 60);
    });
  }, [points, selectedId, mapReady, playing, support]);

  useEffect(() => {
    if (!mapReady || !playing || points.length < 2) {
      if (playing && points.length < 2) onPlaybackEndRef.current?.();
      return;
    }

    const layers = layersRef.current;
    if (!layers) return;

    let cancelled = false;
    let frame = 0;

    void import("leaflet").then(({ default: L }) => {
      if (cancelled) return;
      layers.clearLayers();

      const found = points.findIndex((point) => point.id === selectedIdRef.current);
      let index = found < 0 || found >= points.length - 1 ? 0 : found;
      let progress = 0;
      let lastNow = performance.now();

      const done = L.layerGroup().addTo(layers);
      const inmateMarker = L.marker(mix(points[index].inmate, points[index].inmate, 0), {
        icon: L.divIcon({
          className: "",
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          html: dot(pathColor(points[index].zone)),
        }),
      })
        .addTo(layers)
        .bindTooltip("Preso", { direction: "top" });
      const victimMarker = L.marker(mix(points[index].victim, points[index].victim, 0), {
        icon: L.divIcon({
          className: "",
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          html: dot(VICTIM_DOT),
        }),
      })
        .addTo(layers)
        .bindTooltip("Vítima", { direction: "top" });
      const partialInmate = L.polyline([], { weight: 3, opacity: 0.9 }).addTo(layers);
      const partialVictim = L.polyline([], { weight: 3, opacity: 0.9 }).addTo(layers);

      function drawDone(through: number) {
        done.clearLayers();
        for (let step = 1; step <= through; step += 1) {
          const previous = points[step - 1];
          const current = points[step];
          L.polyline(
            [
              [previous.inmate.latitude, previous.inmate.longitude],
              [current.inmate.latitude, current.inmate.longitude],
            ],
            { color: pathColor(current.zone), weight: 3, opacity: 0.9 },
          ).addTo(done);
          L.polyline(
            [
              [previous.victim.latitude, previous.victim.longitude],
              [current.victim.latitude, current.victim.longitude],
            ],
            { color: pathColor(current.zone), weight: 3, opacity: 0.9 },
          ).addTo(done);
        }
      }

      function paintInmate(step: number) {
        const zone = points[step + 1]?.zone ?? points[step].zone;
        inmateMarker.setIcon(
          L.divIcon({
            className: "",
            iconSize: [14, 14],
            iconAnchor: [7, 7],
            html: dot(pathColor(zone)),
          }),
        );
      }

      drawDone(index);
      paintInmate(index);
      const officers = officersRef.current;
      const paintCrew = (step: number, t = 0) => {
        if (!officers) return;
        const from = points[step];
        const to = points[step + 1] ?? from;
        if (!from) return;
        placeOfficers(
          L,
          officers,
          officerMarkersRef.current,
          officerTrailsRef.current,
          supportDataRef.current,
          momentAt(from, to, t),
        );
      };
      paintCrew(index);
      onCheckpointRef.current?.(points[index].id);

      const tick = (now: number) => {
        if (cancelled) return;
        const from = points[index];
        const to = points[index + 1];
        if (!to) {
          onPlaybackEndRef.current?.();
          return;
        }

        const duration = SEGMENT_MS / Math.max(speedRef.current, 0.5);
        progress += (now - lastNow) / duration;
        lastNow = now;
        const t = Math.min(1, progress);
        const inmate = mix(from.inmate, to.inmate, t);
        const victim = mix(from.victim, to.victim, t);
        inmateMarker.setLatLng(inmate);
        victimMarker.setLatLng(victim);
        paintCrew(index, t);
        partialInmate.setStyle({ color: pathColor(to.zone) });
        partialInmate.setLatLngs([
          [from.inmate.latitude, from.inmate.longitude],
          inmate,
        ]);
        partialVictim.setStyle({ color: pathColor(to.zone) });
        partialVictim.setLatLngs([
          [from.victim.latitude, from.victim.longitude],
          victim,
        ]);

        if (t < 1) {
          frame = window.requestAnimationFrame(tick);
          return;
        }

        drawDone(index + 1);
        partialInmate.setLatLngs([]);
        partialVictim.setLatLngs([]);
        onCheckpointRef.current?.(to.id);
        index += 1;
        if (index >= points.length - 1) {
          onPlaybackEndRef.current?.();
          return;
        }
        paintInmate(index);
        progress = 0;
        lastNow = now;
        frame = window.requestAnimationFrame(tick);
      };

      frame = window.requestAnimationFrame(tick);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [playing, mapReady, points]);

  useEffect(() => {
    const group = supportRef.current;
    if (!group || !mapReady) return;
    let cancelled = false;
    void import("leaflet").then(({ default: L }) => {
      if (cancelled) return;
      group.clearLayers();
      if (!support) return;
      if (!playingRef.current) {
        for (const officer of support.officers) {
          if (officer.points.length < 2) continue;
          L.polyline(
            officer.points.map((point) => [point.latitude, point.longitude] as [number, number]),
            { color: "#0F766E", weight: 4, opacity: 0.9 },
          ).addTo(group);
        }
      }
      const inmateDraw = supportInmateDrawing(support.inmate.length);
      if (inmateDraw.line) {
        L.polyline(
          support.inmate.map((point) => [point.latitude, point.longitude] as [number, number]),
          { color: "#6D4C41", weight: 4, opacity: 0.9, dashArray: "8 8" },
        ).addTo(group);
      }
      const inmate = support.inmate[support.inmate.length - 1];
      if (inmateDraw.marker && inmate) {
        L.marker([inmate.latitude, inmate.longitude], {
          icon: L.divIcon({
            className: "",
            iconSize: [16, 16],
            iconAnchor: [8, 8],
            html: dot("#6D4C41"),
          }),
          zIndexOffset: 580,
        })
          .bindTooltip(supportStoredLabel("Preso no acompanhamento", inmate.recordedAt), {
            direction: "top",
            offset: [0, -8],
          })
          .addTo(group);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [support, mapReady, playing]);

  useEffect(() => {
    if (!mapReady || playing) return;
    const group = officersRef.current;
    if (!group) return;
    let cancelled = false;
    void import("leaflet").then(({ default: L }) => {
      if (cancelled || playingRef.current) return;
      for (const line of officerTrailsRef.current.values()) line.remove();
      officerTrailsRef.current.clear();
      placeOfficers(
        L,
        group,
        officerMarkersRef.current,
        null,
        support,
        selectedMoment(points, selectedId),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [mapReady, playing, support, points, selectedId]);

  return (
    <div ref={containerRef} className="tracking-map h-full w-full bg-[#E8EAED]" />
  );
}
