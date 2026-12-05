"use client";

import { useEffect, useRef, useState } from "react";
import type {
  Circle,
  CircleMarker,
  Layer,
  LayerGroup,
  Map as LeafletMap,
  Marker,
} from "leaflet";
import "leaflet/dist/leaflet.css";

import {
  officerMarkerLabel,
  officerMarkerTone,
  selectedOfficerRadius,
} from "@/services/operations-officer-layer";
import { supportPositionIsStale, supportRecordedLabel } from "@/lib/support-clock";
import type {
  OperationsOfficer,
  OperationsOfficerTrail,
  OperationsPursuitLink,
  OperationsTrack,
} from "@/types/operations";

const GOIANIA: [number, number] = [-16.6869, -49.2648];

type MapPadding = {
  topLeft: [number, number];
  bottomRight: [number, number];
};

type OperationsMapProps = {
  tracks: OperationsTrack[];
  officers?: OperationsOfficer[];
  officerTrails?: OperationsOfficerTrail[];
  pursuitLinks?: OperationsPursuitLink[];
  showOfficers?: boolean;
  showAllVictims?: boolean;
  selectedOfficerId?: string | null;
  focusOrderId?: string | null;
  focusTick?: number;
  padding?: MapPadding;
  onSelect: (orderId: string) => void;
  onOpen?: (orderId: string) => void;
  onSelectOfficer?: (officerId: string) => void;
};

type DrawnTrack = {
  kind: string;
  layers: Layer[];
  victim: Marker | CircleMarker;
  inmate: Marker | null;
  watch: Circle | null;
  radius: Circle | null;
};

function victimIcon(L: typeof import("leaflet"), stale: boolean) {
  const background = stale ? "#94A3B8" : "#2563EB";
  const ring = stale ? "0 0 0 2px #B45309" : "0 0 0 1px rgba(0,0,0,.25)";
  return L.divIcon({
    className: "",
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    html: `<span style="display:block;width:16px;height:16px;border-radius:999px;background:${background};border:2px solid #fff;box-shadow:${ring}"></span>`,
  });
}

function officerIcon(L: typeof import("leaflet"), stale: boolean) {
  return L.divIcon({
    className: "",
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    html: `<img src="/icons/viatura-mapa.png?v=4" alt="" width="16" height="16" style="display:block;width:16px;height:16px;max-width:none;${stale ? "filter:grayscale(1);opacity:.85;" : ""}" />`,
  });
}


function inmateIcon(
  L: typeof import("leaflet"),
  zone: OperationsTrack["zone"],
  stale = false,
) {
  const color = stale ? "#94A3B8" : zone === "violation" ? "#C62828" : "#D97706";
  return L.divIcon({
    className: "",
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    html: `<span style="display:block;width:18px;height:18px;border-radius:999px;background:${color};border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.25)"></span>`,
  });
}

function openOnClick(layer: Layer, orderId: string, onSelect: (orderId: string) => void) {
  layer.on("click", () => onSelect(orderId));
}

function drawTrack(
  L: typeof import("leaflet"),
  group: LayerGroup,
  track: OperationsTrack,
  onSelect: (orderId: string) => void,
  onOpen: (orderId: string) => void,
  includeClear: boolean,
): DrawnTrack | null {
  const stale = !track.distanceFresh;
  const pursuit = track.supportPursuit === true;
  if (track.zone === "clear" && !stale && !includeClear && !pursuit) return null;
  const victim = track.victim.location;
  if (!victim) return null;

  const victimPoint: [number, number] = [victim.latitude, victim.longitude];
  const inmate = track.inmate.location;
  const active = track.zone === "watch" || track.zone === "violation";
  const layers: Layer[] = [];

  let watch: Circle | null = null;
  if (track.zone === "watch") {
    watch = L.circle(victimPoint, {
      radius: track.watchRadiusMeters,
      color: "#E0A100",
      weight: 2,
      fillColor: "#F5D76E",
      fillOpacity: 0.08,
    }).addTo(group);
    openOnClick(watch, track.orderId, onOpen);
    layers.push(watch);
  }

  let radius: Circle | null = null;
  if (active) {
    radius = L.circle(victimPoint, {
      radius: track.radiusMeters,
      color: "#C62828",
      weight: 2,
      fillColor: "#C62828",
      fillOpacity: 0.06,
    }).addTo(group);
    openOnClick(radius, track.orderId, onOpen);
    layers.push(radius);
  }

  const marker: Marker = L.marker(victimPoint, { icon: victimIcon(L, stale) }).addTo(
    group,
  );
  const recorded = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(victim.recordedAt));
  marker.bindTooltip(
    stale
      ? `${track.victim.name} · posição desatualizada às ${recorded}`
      : track.victim.name,
    { direction: "top", offset: [0, -8] },
  );
  openOnClick(marker, track.orderId, onSelect);
  layers.push(marker);

  let inmateMarker: Marker | null = null;
  if ((active || pursuit) && inmate) {
    const inmateStale = pursuit && supportPositionIsStale(inmate.recordedAt, Date.now());
    inmateMarker = L.marker([inmate.latitude, inmate.longitude], {
      icon: inmateIcon(L, pursuit ? "violation" : track.zone, inmateStale),
    })
      .bindTooltip(
        inmateStale
          ? supportRecordedLabel(track.inmate.name, inmate.recordedAt, Date.now())
          : track.inmate.name,
        { direction: "top", offset: [0, -8] },
      )
      .addTo(group);
    openOnClick(inmateMarker, track.orderId, onSelect);
    layers.push(inmateMarker);
  }

  return {
    kind: `${track.zone}:${track.signal}:${track.locationGap}:${track.distanceFresh}`,
    layers,
    victim: marker,
    inmate: inmateMarker,
    watch,
    radius,
  };
}

function moveTrack(L: typeof import("leaflet"), drawn: DrawnTrack, track: OperationsTrack) {
  const victim = track.victim.location;
  if (!victim) return;
  const victimPoint: [number, number] = [victim.latitude, victim.longitude];
  drawn.victim.setLatLng(victimPoint);
  if (track.zone !== "clear") {
    drawn.victim.setTooltipContent(track.victim.name);
  }
  drawn.watch?.setLatLng(victimPoint);
  drawn.watch?.setRadius(track.watchRadiusMeters);
  drawn.radius?.setLatLng(victimPoint);
  drawn.radius?.setRadius(track.radiusMeters);

  const inmate = track.inmate.location;
  if (drawn.inmate && inmate) {
    const now = Date.now();
    const inmateStale =
      track.supportPursuit === true && supportPositionIsStale(inmate.recordedAt, now);
    drawn.inmate.setLatLng([inmate.latitude, inmate.longitude]);
    drawn.inmate.setIcon(
      inmateIcon(L, track.supportPursuit ? "violation" : track.zone, inmateStale),
    );
    drawn.inmate.setTooltipContent(
      inmateStale
        ? supportRecordedLabel(track.inmate.name, inmate.recordedAt, now)
        : track.inmate.name,
    );
  }
}

const DEFAULT_PADDING: MapPadding = {
  topLeft: [24, 88],
  bottomRight: [380, 36],
};

function trackPoints(track: OperationsTrack | undefined): [number, number][] {
  if (!track?.victim.location) return [];
  const points: [number, number][] = [
    [track.victim.location.latitude, track.victim.location.longitude],
  ];
  if (track.inmate.location) {
    points.push([
      track.inmate.location.latitude,
      track.inmate.location.longitude,
    ]);
  }
  return points;
}

export function OperationsMap({
  tracks,
  officers = [],
  officerTrails = [],
  pursuitLinks = [],
  showOfficers = false,
  showAllVictims = false,
  selectedOfficerId = null,
  focusOrderId = null,
  focusTick = 0,
  padding = DEFAULT_PADDING,
  onSelect,
  onOpen,
  onSelectOfficer,
}: OperationsMapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const groupRef = useRef<LayerGroup | null>(null);
  const officerGroupRef = useRef<LayerGroup | null>(null);
  const drawnRef = useRef<Map<string, DrawnTrack>>(new Map());
  const fittedRef = useRef("");
  const focusRequestRef = useRef("");
  const onSelectRef = useRef(onSelect);
  const onOpenRef = useRef(onOpen);
  const onSelectOfficerRef = useRef(onSelectOfficer);
  const paddingRef = useRef(padding);
  const [mapReady, setMapReady] = useState(false);
  onSelectRef.current = onSelect;
  onOpenRef.current = onOpen;
  onSelectOfficerRef.current = onSelectOfficer;
  paddingRef.current = padding;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return;
    let cancelled = false;

    void import("leaflet").then((L) => {
      if (cancelled || !hostRef.current || mapRef.current) return;
      const map = L.map(hostRef.current, {
        zoomControl: false,
        attributionControl: true,
      }).setView(GOIANIA, 12);
      L.control.zoom({ position: "bottomleft" }).addTo(map);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap",
        maxZoom: 19,
      }).addTo(map);
      groupRef.current = L.layerGroup().addTo(map);
      officerGroupRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      setMapReady(true);
    });

    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      groupRef.current = null;
      officerGroupRef.current = null;
      drawnRef.current.clear();
      setMapReady(false);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const frame = window.requestAnimationFrame(() => map.invalidateSize());
    return () => window.cancelAnimationFrame(frame);
  }, [mapReady, focusTick]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group || !mapReady) return;
    const map = mapRef.current;
    let cancelled = false;

    void import("leaflet").then((L) => {
      if (cancelled || !groupRef.current || !mapRef.current) return;
      const seen = new Set<string>();
      const bounds: [number, number][] = [];

      for (const track of tracks) {
        const victim = track.victim.location;
        if (!victim) continue;
        if (
          track.zone === "clear" &&
          track.distanceFresh &&
          !showAllVictims &&
          !track.supportPursuit
        ) {
          continue;
        }
        seen.add(track.orderId);
        bounds.push([victim.latitude, victim.longitude]);
        if (track.inmate.location) {
          bounds.push([
            track.inmate.location.latitude,
            track.inmate.location.longitude,
          ]);
        }

        const current = drawnRef.current.get(track.orderId);
        if (current && current.kind !== track.zone) {
          for (const layer of current.layers) layer.remove();
          drawnRef.current.delete(track.orderId);
        }

        const drawn = drawnRef.current.get(track.orderId);
        if (!drawn) {
          const created = drawTrack(
            L,
            group,
            track,
            (orderId) => onSelectRef.current(orderId),
            (orderId) => (onOpenRef.current ?? onSelectRef.current)(orderId),
            showAllVictims,
          );
          if (created) drawnRef.current.set(track.orderId, created);
        } else {
          moveTrack(L, drawn, track);
        }
      }

      for (const [orderId, drawn] of drawnRef.current) {
        if (seen.has(orderId)) continue;
        for (const layer of drawn.layers) layer.remove();
        drawnRef.current.delete(orderId);
      }

      if (!map) return;
      const pad = paddingRef.current;
      const focusKey = focusOrderId ? `${focusOrderId}:${focusTick}` : "";
      if (focusOrderId && focusRequestRef.current !== focusKey) {
        const points = trackPoints(
          tracks.find((track) => track.orderId === focusOrderId),
        );
        if (points.length > 0) {
          focusRequestRef.current = focusKey;
          map.fitBounds(points, {
            paddingTopLeft: pad.topLeft,
            paddingBottomRight: pad.bottomRight,
            maxZoom: 16,
          });
        }
      } else if (!focusOrderId) {
        const fitKey = `all:${focusTick}:${[...seen].sort().join(",")}`;
        if (bounds.length > 0 && fittedRef.current !== fitKey) {
          fittedRef.current = fitKey;
          map.fitBounds(bounds, {
            paddingTopLeft: pad.topLeft,
            paddingBottomRight: pad.bottomRight,
            maxZoom: 14,
          });
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [tracks, mapReady, focusOrderId, focusTick, showAllVictims]);

  useEffect(() => {
    const group = officerGroupRef.current;
    if (!group || !mapReady) return;
    let cancelled = false;

    void import("leaflet").then((L) => {
      if (cancelled || !officerGroupRef.current) return;
      group.clearLayers();
      const names = new Map(officers.map((officer) => [officer.id, officer.name]));
      for (const link of pursuitLinks) {
        const officer = officers.find((item) => item.id === link.officerId);
        if (!officer) continue;
        L.polyline(
          [
            [officer.latitude, officer.longitude],
            [link.latitude, link.longitude],
          ],
          { color: "#C62828", weight: 3, opacity: 0.9, dashArray: "6 8" },
        )
          .bindTooltip(names.get(officer.id) ?? "Apoio policial", { sticky: true })
          .addTo(group);
        if (!showOfficers) {
          L.marker([officer.latitude, officer.longitude], {
            icon: officerIcon(L, officerMarkerTone(officer) === "stale"),
            zIndexOffset: 500,
          })
            .bindTooltip(officerMarkerLabel(officer), {
              direction: "top",
              offset: [0, -8],
            })
            .addTo(group);
        }
      }
      for (const trail of officerTrails) {
        const accompanying = pursuitLinks.some(
          (link) => link.officerId === trail.officerId && link.orderId === trail.orderId,
        );
        if (!showOfficers && !accompanying) continue;
        if (trail.points.length < 2) continue;
        L.polyline(
          trail.points.map((point) => [point.latitude, point.longitude]),
          { color: "#0F766E", weight: 4, opacity: 0.85 },
        )
          .bindTooltip(names.get(trail.officerId) ?? "Apoio policial", {
            sticky: true,
          })
          .addTo(group);
      }
      if (!showOfficers) return;
      for (const officer of officers) {
        const stale = officerMarkerTone(officer) === "stale";
        const marker = L.marker([officer.latitude, officer.longitude], {
          icon: officerIcon(L, stale),
          zIndexOffset: 500,
        })
          .bindTooltip(officerMarkerLabel(officer), {
            direction: "top",
            offset: [0, -8],
          })
          .addTo(group);
        marker.on("click", () => onSelectOfficerRef.current?.(officer.id));
      }
      const radius = selectedOfficerRadius(officers, selectedOfficerId);
      if (radius) {
        L.circle([radius.latitude, radius.longitude], {
          radius: radius.radiusMeters,
          color: "#0F766E",
          weight: 2,
          fillColor: "#0F766E",
          fillOpacity: 0.08,
          interactive: false,
        }).addTo(group);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [officerTrails, officers, pursuitLinks, showOfficers, selectedOfficerId, mapReady]);

  return (
    <div className="operations-map relative h-full w-full">
      <div ref={hostRef} className="h-full w-full" />
      <style>{`
        .operations-map .leaflet-interactive {
          cursor: pointer;
        }
      `}</style>
    </div>
  );
}
