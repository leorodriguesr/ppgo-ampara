"use client";

import { useEffect, useRef, useState } from "react";
import type {
  Circle,
  Layer,
  LayerGroup,
  Map as LeafletMap,
  Marker,
  Polyline,
} from "leaflet";
import "leaflet/dist/leaflet.css";

import {
  glidePosition,
  parkedMarkerMotion,
  planMarkerMove,
  type MarkerMotion,
} from "@/services/marker-motion";
import {
  officerMarkerLabel,
  officerMarkerTone,
  selectedOfficerRadius,
  trackMarkerStructure,
} from "@/services/operations-officer-layer";
import { vehicleMarkHtml, VEHICLE_MARK } from "@/components/operations/vehicle-mark";
import { monitoringIntervals, officerIdleSeconds } from "@/services/proximity-policy";
import { supportPositionIsStale, supportRecordedLabel } from "@/lib/support-clock";
import type {
  OperationsOfficer,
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
  pursuitLinks?: OperationsPursuitLink[];
  showOfficers?: boolean;
  showAllVictims?: boolean;
  outsidePhones?: OperationsTrack[];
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
  victim: Marker;
  victimStale: boolean;
  inmate: Marker | null;
  inmateIconKey: string;
  watch: Circle | null;
  radius: Circle | null;
};

type HeldOfficer = {
  marker: Marker;
  stale: boolean;
  clickable: boolean;
};

type OfficerScene = {
  markers: Map<string, HeldOfficer>;
  links: Map<string, Polyline>;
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
  const { width, height } = VEHICLE_MARK;
  return L.divIcon({
    className: "",
    iconSize: [width, height],
    iconAnchor: [width / 2, height / 2],
    html: vehicleMarkHtml(stale),
  });
}


function phoneInmateIcon(L: typeof import("leaflet")) {
  return L.divIcon({
    className: "",
    iconSize: [14, 14],
    iconAnchor: [7, 7],
    html: `<span style="display:block;width:14px;height:14px;border-radius:999px;background:#1B2A41;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.2)"></span>`,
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

function victimTooltip(track: OperationsTrack, stale: boolean) {
  const victim = track.victim.location;
  if (!victim || !stale) return track.victim.name;
  const recorded = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(victim.recordedAt));
  return `${track.victim.name} · posição desatualizada às ${recorded}`;
}

function inmateIconKey(track: OperationsTrack, inmateStale: boolean) {
  return `${track.supportPursuit ? "violation" : track.zone}:${inmateStale ? "stale" : "fresh"}`;
}

const INMATE_GLIDE_MS = monitoringIntervals.violationSeconds * 1000;

function expectedTrackIntervalMs(zone: OperationsTrack["zone"]) {
  if (zone === "violation") return monitoringIntervals.violationSeconds * 1000;
  if (zone === "watch") return monitoringIntervals.watchSeconds * 1000;
  return monitoringIntervals.farSeconds * 1000;
}

/** O policial sem rota envia a cada 20s. O deslize acompanha esse intervalo. */
const OFFICER_GLIDE_INTERVAL_MS = officerIdleSeconds * 1000;

type LatLngLayer = { setLatLng(latlng: [number, number]): void };

function motionKey(actor: "v" | "i" | "o" | "p", id: string) {
  return `${actor}:${id}`;
}

function parkFix(
  motions: Map<string, MarkerMotion>,
  key: string,
  fix: { latitude: number; longitude: number; recordedAt: string },
) {
  const recordedAt = Date.parse(fix.recordedAt);
  if (!Number.isFinite(recordedAt)) return;
  motions.set(
    key,
    parkedMarkerMotion({
      latitude: fix.latitude,
      longitude: fix.longitude,
      recordedAt,
    }),
  );
}

function followFix(
  motions: Map<string, MarkerMotion>,
  key: string,
  marker: Marker,
  fix: { latitude: number; longitude: number; recordedAt: string },
  expectedIntervalMs: number,
  kick: () => void,
  follow: LatLngLayer[],
  continuous = false,
) {
  const recordedAt = Date.parse(fix.recordedAt);
  const current = marker.getLatLng();
  const plan = planMarkerMove({
    previous: motions.get(key)?.accepted ?? null,
    next: { latitude: fix.latitude, longitude: fix.longitude, recordedAt },
    displayed: { latitude: current.lat, longitude: current.lng },
    now: Date.now(),
    startedAt: performance.now(),
    expectedIntervalMs,
    continuous,
  });
  if (plan.kind === "ignore") return;
  motions.set(key, plan.motion);
  if (plan.kind === "snap") {
    const point: [number, number] = [fix.latitude, fix.longitude];
    marker.setLatLng(point);
    for (const layer of follow) layer.setLatLng(point);
    return;
  }
  kick();
}

function lineEnd(line: Polyline): [number, number] | null {
  const raw = line.getLatLngs() as Array<{ lat: number; lng: number } | [number, number]>;
  const end = raw[raw.length - 1];
  if (!end) return null;
  if (Array.isArray(end)) return [end[0], end[1]];
  return [end.lat, end.lng];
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
  marker.bindTooltip(victimTooltip(track, stale), { direction: "top", offset: [0, -8] });
  openOnClick(marker, track.orderId, onSelect);
  layers.push(marker);

  let inmateMarker: Marker | null = null;
  let inmateKey = "none";
  if ((active || pursuit) && inmate) {
    const inmateStale = pursuit && supportPositionIsStale(inmate.recordedAt, Date.now());
    inmateKey = inmateIconKey(track, inmateStale);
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
    kind: trackMarkerStructure(track),
    layers,
    victim: marker,
    victimStale: stale,
    inmate: inmateMarker,
    inmateIconKey: inmateKey,
    watch,
    radius,
  };
}

function moveTrack(
  L: typeof import("leaflet"),
  drawn: DrawnTrack,
  track: OperationsTrack,
  motions: Map<string, MarkerMotion>,
  kick: () => void,
) {
  const victim = track.victim.location;
  if (!victim) return;
  const stale = !track.distanceFresh;
  const intervalMs = expectedTrackIntervalMs(track.zone);
  const follow: LatLngLayer[] = [];
  if (drawn.watch) follow.push(drawn.watch);
  if (drawn.radius) follow.push(drawn.radius);
  followFix(
    motions,
    motionKey("v", track.orderId),
    drawn.victim,
    victim,
    intervalMs,
    kick,
    follow,
  );
  if (drawn.victimStale !== stale) {
    drawn.victim.setIcon(victimIcon(L, stale));
    drawn.victimStale = stale;
  }
  drawn.victim.setTooltipContent(victimTooltip(track, stale));
  drawn.watch?.setRadius(track.watchRadiusMeters);
  drawn.radius?.setRadius(track.radiusMeters);

  const inmate = track.inmate.location;
  if (drawn.inmate && inmate) {
    const now = Date.now();
    const inmateStale =
      track.supportPursuit === true && supportPositionIsStale(inmate.recordedAt, now);
    const iconKey = inmateIconKey(track, inmateStale);
    followFix(
      motions,
      motionKey("i", track.orderId),
      drawn.inmate,
      inmate,
      INMATE_GLIDE_MS,
      kick,
      [],
      true,
    );
    if (drawn.inmateIconKey !== iconKey) {
      drawn.inmate.setIcon(
        inmateIcon(L, track.supportPursuit ? "violation" : track.zone, inmateStale),
      );
      drawn.inmateIconKey = iconKey;
    }
    drawn.inmate.setTooltipContent(
      inmateStale
        ? supportRecordedLabel(track.inmate.name, inmate.recordedAt, now)
        : track.inmate.name,
    );
  }
}

function emptyOfficerScene(): OfficerScene {
  return {
    markers: new Map(),
    links: new Map(),
    radius: null,
  };
}

function dropMissing<T extends Layer>(kept: Set<string>, layers: Map<string, T>) {
  for (const [key, layer] of layers) {
    if (kept.has(key)) continue;
    layer.remove();
    layers.delete(key);
  }
}

function displayedPoint(marker: Marker): [number, number] {
  const at = marker.getLatLng();
  return [at.lat, at.lng];
}

function syncOfficerScene(
  L: typeof import("leaflet"),
  group: LayerGroup,
  scene: OfficerScene,
  input: {
    officers: OperationsOfficer[];
    pursuitLinks: OperationsPursuitLink[];
    showOfficers: boolean;
    selectedOfficerId: string | null;
    onSelectOfficer: (officerId: string) => void;
    motions: Map<string, MarkerMotion>;
    kick: () => void;
  },
) {
  const names = new Map(input.officers.map((officer) => [officer.id, officer.name]));
  const visible = input.showOfficers
    ? input.officers
    : input.officers.filter((officer) =>
        input.pursuitLinks.some((link) => link.officerId === officer.id),
      );
  const markerKeys = new Set<string>();
  for (const officer of visible) {
    markerKeys.add(officer.id);
    const stale = officerMarkerTone(officer) === "stale";
    const held = scene.markers.get(officer.id);
    const key = motionKey("o", officer.id);
    if (!held) {
      const marker = L.marker([officer.latitude, officer.longitude], {
        icon: officerIcon(L, stale),
        zIndexOffset: 500,
      })
        .bindTooltip(officerMarkerLabel(officer), {
          direction: "top",
          offset: [0, -14],
        })
        .addTo(group);
      if (input.showOfficers) {
        marker.on("click", () => input.onSelectOfficer(officer.id));
      }
      scene.markers.set(officer.id, {
        marker,
        stale,
        clickable: input.showOfficers,
      });
      parkFix(input.motions, key, officer);
      continue;
    }
    followFix(
      input.motions,
      key,
      held.marker,
      officer,
      OFFICER_GLIDE_INTERVAL_MS,
      input.kick,
      [],
    );
    if (held.stale !== stale) {
      held.marker.setIcon(officerIcon(L, stale));
      held.stale = stale;
    }
    held.marker.setTooltipContent(officerMarkerLabel(officer));
    if (held.clickable !== input.showOfficers) {
      held.marker.off("click");
      if (input.showOfficers) {
        held.marker.on("click", () => input.onSelectOfficer(officer.id));
      }
      held.clickable = input.showOfficers;
    }
  }
  for (const [id, held] of scene.markers) {
    if (markerKeys.has(id)) continue;
    held.marker.remove();
    scene.markers.delete(id);
    input.motions.delete(motionKey("o", id));
  }

  const linkKeys = new Set<string>();
  for (const link of input.pursuitLinks) {
    const officer = input.officers.find((item) => item.id === link.officerId);
    const held = scene.markers.get(link.officerId);
    if (!officer || !held) continue;
    const key = `${link.officerId}:${link.orderId}`;
    linkKeys.add(key);
    const latlngs: [number, number][] = [
      displayedPoint(held.marker),
      [link.latitude, link.longitude],
    ];
    const label = names.get(officer.id) ?? "Apoio policial";
    const existing = scene.links.get(key);
    if (existing) {
      existing.setLatLngs(latlngs);
      existing.setTooltipContent(label);
    } else {
      scene.links.set(
        key,
        L.polyline(latlngs, {
          color: "#C62828",
          weight: 3,
          opacity: 0.9,
          dashArray: "6 8",
        })
          .bindTooltip(label, { sticky: true })
          .addTo(group),
      );
    }
  }
  dropMissing(linkKeys, scene.links);

  const radius = input.showOfficers
    ? selectedOfficerRadius(input.officers, input.selectedOfficerId)
    : null;
  if (!radius) {
    scene.radius?.remove();
    scene.radius = null;
    return;
  }
  const selected = input.selectedOfficerId
    ? scene.markers.get(input.selectedOfficerId)
    : undefined;
  const center: [number, number] = selected
    ? displayedPoint(selected.marker)
    : [radius.latitude, radius.longitude];
  if (!scene.radius) {
    scene.radius = L.circle(center, {
      radius: radius.radiusMeters,
      color: "#0F766E",
      weight: 2,
      fillColor: "#0F766E",
      fillOpacity: 0.08,
      interactive: false,
    }).addTo(group);
    return;
  }
  scene.radius.setLatLng(center);
  scene.radius.setRadius(radius.radiusMeters);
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
  pursuitLinks = [],
  showOfficers = false,
  showAllVictims = false,
  outsidePhones = [],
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
  const phoneMarkersRef = useRef<Map<string, Marker>>(new Map());
  const officerSceneRef = useRef<OfficerScene>(emptyOfficerScene());
  const motionRef = useRef<Map<string, MarkerMotion>>(new Map());
  const rafRef = useRef(0);
  const stepRef = useRef<(now: number) => boolean>(() => false);
  const fittedRef = useRef("");
  const focusRequestRef = useRef("");
  const onSelectRef = useRef(onSelect);
  const onOpenRef = useRef(onOpen);
  const onSelectOfficerRef = useRef(onSelectOfficer);
  const paddingRef = useRef(padding);
  const selectedOfficerIdRef = useRef(selectedOfficerId);
  const [mapReady, setMapReady] = useState(false);
  onSelectRef.current = onSelect;
  onOpenRef.current = onOpen;
  onSelectOfficerRef.current = onSelectOfficer;
  paddingRef.current = padding;
  selectedOfficerIdRef.current = selectedOfficerId;

  stepRef.current = (now: number) => {
    let moving = false;
    for (const [key, motion] of motionRef.current) {
      if (!motion.glide) continue;
      const at = glidePosition(motion.glide, now);
      const point: [number, number] = [at.latitude, at.longitude];
      if (key.startsWith("v:")) {
        const drawn = drawnRef.current.get(key.slice(2));
        if (!drawn) {
          motion.glide = null;
          continue;
        }
        drawn.victim.setLatLng(point);
        drawn.watch?.setLatLng(point);
        drawn.radius?.setLatLng(point);
      } else if (key.startsWith("i:")) {
        const drawn = drawnRef.current.get(key.slice(2));
        if (!drawn?.inmate) {
          motion.glide = null;
          continue;
        }
        drawn.inmate.setLatLng(point);
      } else if (key.startsWith("p:")) {
        const marker = phoneMarkersRef.current.get(key.slice(2));
        if (!marker) {
          motion.glide = null;
          continue;
        }
        marker.setLatLng(point);
      } else if (key.startsWith("o:")) {
        const officerId = key.slice(2);
        const held = officerSceneRef.current.markers.get(officerId);
        if (!held) {
          motion.glide = null;
          continue;
        }
        held.marker.setLatLng(point);
        for (const [linkKey, line] of officerSceneRef.current.links) {
          if (!linkKey.startsWith(`${officerId}:`)) continue;
          const end = lineEnd(line);
          if (!end) continue;
          line.setLatLngs([point, end]);
        }
        if (
          selectedOfficerIdRef.current === officerId &&
          officerSceneRef.current.radius
        ) {
          officerSceneRef.current.radius.setLatLng(point);
        }
      }
      if (at.done) motion.glide = null;
      else moving = true;
    }
    return moving;
  };

  const kickMotion = () => {
    if (rafRef.current) return;
    const loop = (now: number) => {
      const moving = stepRef.current(now);
      rafRef.current = moving ? window.requestAnimationFrame(loop) : 0;
    };
    rafRef.current = window.requestAnimationFrame(loop);
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return;
    let cancelled = false;
    const drawn = drawnRef.current;
    const motions = motionRef.current;
    const raf = rafRef;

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
      if (raf.current) window.cancelAnimationFrame(raf.current);
      raf.current = 0;
      motions.clear();
      drawn.clear();
      phoneMarkersRef.current.clear();
      officerSceneRef.current = emptyOfficerScene();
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
        const nextKind = trackMarkerStructure(track);
        if (current && current.kind !== nextKind) {
          for (const layer of current.layers) layer.remove();
          drawnRef.current.delete(track.orderId);
          motionRef.current.delete(motionKey("v", track.orderId));
          motionRef.current.delete(motionKey("i", track.orderId));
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
          if (created) {
            drawnRef.current.set(track.orderId, created);
            parkFix(motionRef.current, motionKey("v", track.orderId), victim);
            if (created.inmate && track.inmate.location) {
              parkFix(
                motionRef.current,
                motionKey("i", track.orderId),
                track.inmate.location,
              );
            }
          }
        } else {
          moveTrack(L, drawn, track, motionRef.current, kickMotion);
        }
      }

      for (const [orderId, drawn] of drawnRef.current) {
        if (seen.has(orderId)) continue;
        for (const layer of drawn.layers) layer.remove();
        drawnRef.current.delete(orderId);
        motionRef.current.delete(motionKey("v", orderId));
        motionRef.current.delete(motionKey("i", orderId));
      }

      const phoneSeen = new Set<string>();
      for (const track of outsidePhones) {
        if (track.zone !== "clear" || track.supportPursuit) continue;
        const phone = track.inmate.phoneLocation;
        if (!phone) continue;
        phoneSeen.add(track.orderId);
        bounds.push([phone.latitude, phone.longitude]);
        const point: [number, number] = [phone.latitude, phone.longitude];
        const existing = phoneMarkersRef.current.get(track.orderId);
        if (existing) {
          followFix(
            motionRef.current,
            motionKey("p", track.orderId),
            existing,
            phone,
            INMATE_GLIDE_MS,
            kickMotion,
            [],
            true,
          );
          existing.setTooltipContent(`${track.inmate.name} · aplicativo`);
          continue;
        }
        const marker = L.marker(point, { icon: phoneInmateIcon(L) })
          .bindTooltip(`${track.inmate.name} · aplicativo`, {
            direction: "top",
            offset: [0, -8],
          })
          .addTo(group);
        openOnClick(marker, track.orderId, (orderId) => onSelectRef.current(orderId));
        phoneMarkersRef.current.set(track.orderId, marker);
        parkFix(motionRef.current, motionKey("p", track.orderId), phone);
      }
      for (const [orderId, marker] of phoneMarkersRef.current) {
        if (phoneSeen.has(orderId)) continue;
        marker.remove();
        phoneMarkersRef.current.delete(orderId);
        motionRef.current.delete(motionKey("p", orderId));
      }

      if (!map) return;
      const pad = paddingRef.current;
      const focusKey = focusOrderId ? `${focusOrderId}:${focusTick}` : "";
      if (focusOrderId && focusRequestRef.current !== focusKey) {
        const focused = tracks.find((track) => track.orderId === focusOrderId);
        const outside = outsidePhones.find((track) => track.orderId === focusOrderId);
        const phone = outside?.inmate.phoneLocation;
        const points = phone
          ? ([[phone.latitude, phone.longitude]] as [number, number][])
          : trackPoints(focused);
        if (points.length > 0) {
          focusRequestRef.current = focusKey;
          map.fitBounds(points, {
            paddingTopLeft: pad.topLeft,
            paddingBottomRight: pad.bottomRight,
            maxZoom: 16,
          });
        }
      } else if (!focusOrderId) {
        const fitKey = `all:${focusTick}:${[...seen].sort().join(",")}:${[...phoneSeen].sort().join(",")}`;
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
  }, [tracks, outsidePhones, mapReady, focusOrderId, focusTick, showAllVictims]);

  useEffect(() => {
    const group = officerGroupRef.current;
    if (!group || !mapReady) return;
    let cancelled = false;

    void import("leaflet").then((L) => {
      if (cancelled || !officerGroupRef.current) return;
      syncOfficerScene(L, group, officerSceneRef.current, {
        officers,
        pursuitLinks,
        showOfficers,
        selectedOfficerId,
        onSelectOfficer: (officerId) => onSelectOfficerRef.current?.(officerId),
        motions: motionRef.current,
        kick: kickMotion,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [officers, pursuitLinks, showOfficers, selectedOfficerId, mapReady]);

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
