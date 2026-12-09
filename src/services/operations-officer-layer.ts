import type { OperationsOfficer, OperationsTrack } from "@/types/operations";

export function officerMarkerLabel(officer: OperationsOfficer) {
  if (officer.current) return officer.name;
  const recorded = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(officer.recordedAt));
  return `${officer.name} · posição desatualizada às ${recorded}`;
}

export function officerMarkerTone(officer: OperationsOfficer) {
  return officer.current ? "current" : "stale";
}

/**
 * Camadas do caso. Coordenada, sinal e frescor ficam de fora:
 * o marcador já desenhado só muda de lugar.
 */
export function trackMarkerStructure(track: OperationsTrack) {
  const active = track.zone === "watch" || track.zone === "violation";
  const pursuit = track.supportPursuit === true;
  const inmate = Boolean((active || pursuit) && track.inmate.location);
  return [
    track.zone,
    track.zone === "watch" ? "watch" : "",
    active ? "radius" : "",
    inmate ? "inmate" : "",
  ].join(":");
}

export function orderMarkers(tracks: OperationsTrack[]) {
  return tracks.map((track) => ({
    orderId: track.orderId,
    victim: track.victim.location,
    inmate: track.inmate.location,
    radiusMeters: track.radiusMeters,
  }));
}

export function withOfficerLayer(
  tracks: OperationsTrack[],
  officers: OperationsOfficer[],
) {
  return {
    orders: orderMarkers(tracks),
    officers,
  };
}

export function selectedOfficerRadius(
  officers: OperationsOfficer[],
  selectedId: string | null,
) {
  if (!selectedId) return null;
  const officer = officers.find((item) => item.id === selectedId);
  if (!officer || officer.statewide) return null;
  return {
    latitude: officer.latitude,
    longitude: officer.longitude,
    radiusMeters: officer.radiusMeters,
  };
}
