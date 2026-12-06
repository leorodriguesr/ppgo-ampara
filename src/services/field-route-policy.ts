import {
  GOOGLE_ROUTES_FIELD_MASK,
  fieldRouteConfig,
} from "@/config/field-route";
import { haversineDistanceMeters } from "@/lib/geo";

export type RouteTarget = "victim" | "inmate";

export type RouteStartState = {
  routeTarget: string | null;
  routeOccurrencePublicId: string | null;
  routeStartedAt: Date | null;
};

/** O cálculo não abre acompanhamento. Conserva o início só da mesma ocorrência e do mesmo destino. */
export function keptRouteStartedAt(input: {
  destination: RouteTarget;
  occurrencePublicId: string;
  stored: RouteStartState | null;
}) {
  if (
    !input.stored?.routeStartedAt ||
    input.stored.routeTarget !== input.destination ||
    input.stored.routeOccurrencePublicId !== input.occurrencePublicId
  ) {
    return null;
  }
  return input.stored.routeStartedAt;
}

/** Iniciar grava o horário. Recalcular o mesmo acompanhamento conserva o valor. */
export function committedRouteStartedAt(input: {
  now: Date;
  destination: RouteTarget;
  occurrencePublicId: string;
  stored: RouteStartState | null;
}) {
  return keptRouteStartedAt(input) ?? input.now;
}

export function routeStartedAtAfterGoogleFailure(startedAt: Date | null) {
  return startedAt;
}

export function routeStartedAtAfterRelease() {
  return null;
}

export type RouteLatLng = {
  latitude: number;
  longitude: number;
};

export type StoredFieldRoute = {
  successAt: Date;
  origin: RouteLatLng;
  destinationPoint: RouteLatLng;
  target: RouteTarget;
  occurrencePublicId: string;
  distanceMeters: number;
  durationSeconds: number;
  points: RouteLatLng[];
};

/** Rumo utilizável na origem. Fora da faixa, a rota segue sem heading. */
export function acceptedRouteHeading(heading: number | null | undefined) {
  if (heading == null || !Number.isFinite(heading) || heading < 0 || heading > 360) {
    return null;
  }
  return Math.round(heading) % 360;
}

export function googleRoutesPayload(
  origin: RouteLatLng,
  destination: RouteLatLng,
  heading?: number | null,
) {
  const location: {
    latLng: { latitude: number; longitude: number };
    heading?: number;
  } = {
    latLng: {
      latitude: origin.latitude,
      longitude: origin.longitude,
    },
  };
  const accepted = acceptedRouteHeading(heading);
  if (accepted != null) location.heading = accepted;
  return {
    origin: { location },
    destination: {
      location: {
        latLng: {
          latitude: destination.latitude,
          longitude: destination.longitude,
        },
      },
    },
    travelMode: "DRIVE" as const,
    routingPreference: "TRAFFIC_UNAWARE" as const,
  };
}

export function googleRoutesCall(
  origin: RouteLatLng,
  destination: RouteLatLng,
  heading?: number | null,
) {
  return {
    fieldMask: GOOGLE_ROUTES_FIELD_MASK,
    body: googleRoutesPayload(origin, destination, heading),
  };
}

export function resolveRoutingOrigin(
  officer: RouteLatLng,
  requested: (RouteLatLng & { accuracyMeters: number }) | null | undefined,
  offRoute: boolean,
): RouteLatLng {
  if (
    offRoute &&
    requested &&
    Number.isFinite(requested.latitude) &&
    Number.isFinite(requested.longitude) &&
    requested.latitude >= -90 &&
    requested.latitude <= 90 &&
    requested.longitude >= -180 &&
    requested.longitude <= 180 &&
    requested.accuracyMeters > 0 &&
    requested.accuracyMeters <= fieldRouteConfig.routeOriginAccuracyMeters
  ) {
    return { latitude: requested.latitude, longitude: requested.longitude };
  }
  return { latitude: officer.latitude, longitude: officer.longitude };
}

export function googleRouteIntervalSeconds(input: {
  sameTarget: boolean;
  offRoute: boolean;
  destinationMoved: boolean;
  target: RouteTarget;
  accompanimentActive: boolean;
}) {
  if (!input.sameTarget) return 0;
  if (input.offRoute) return fieldRouteConfig.offRouteIntervalSeconds;
  if (
    input.destinationMoved &&
    input.target === "inmate" &&
    input.accompanimentActive
  ) {
    return fieldRouteConfig.activeAggressorIntervalSeconds;
  }
  if (input.destinationMoved) return fieldRouteConfig.destinationIntervalSeconds;
  return fieldRouteConfig.minIntervalSeconds;
}

export function decodeEncodedPolyline(encoded: string): RouteLatLng[] {
  const points: RouteLatLng[] = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;

  while (index < encoded.length) {
    const latitudeChange = decodeChunk(encoded);
    const longitudeChange = decodeChunk(encoded);
    if (latitudeChange == null || longitudeChange == null) return [];
    latitude += latitudeChange.value;
    longitude += longitudeChange.value;
    index = longitudeChange.index;
    points.push({ latitude: latitude / 1e5, longitude: longitude / 1e5 });
  }

  return points;

  function decodeChunk(value: string) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      if (index >= value.length) return null;
      byte = value.charCodeAt(index) - 63;
      index += 1;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const changed = result & 1 ? ~(result >> 1) : result >> 1;
    return { value: changed, index };
  }
}

export function encodePolyline(points: RouteLatLng[]) {
  let previousLatitude = 0;
  let previousLongitude = 0;
  let encoded = "";
  for (const point of points) {
    const latitude = Math.round(point.latitude * 1e5);
    const longitude = Math.round(point.longitude * 1e5);
    encoded += encodeChunk(latitude - previousLatitude);
    encoded += encodeChunk(longitude - previousLongitude);
    previousLatitude = latitude;
    previousLongitude = longitude;
  }
  return encoded;
}

function encodeChunk(value: number) {
  let changed = value < 0 ? ~(value << 1) : value << 1;
  let encoded = "";
  while (changed >= 0x20) {
    encoded += String.fromCharCode((0x20 | (changed & 0x1f)) + 63);
    changed >>= 5;
  }
  encoded += String.fromCharCode(changed + 63);
  return encoded;
}

export function parseGoogleRoutesBody(body: unknown): {
  distanceMeters: number;
  durationSeconds: number;
  encodedPolyline: string;
} | null {
  if (!body || typeof body !== "object") return null;
  const routes = (body as { routes?: unknown }).routes;
  if (!Array.isArray(routes) || !routes[0] || typeof routes[0] !== "object") {
    return null;
  }
  const route = routes[0] as {
    distanceMeters?: unknown;
    duration?: unknown;
    polyline?: { encodedPolyline?: unknown };
  };
  const distanceMeters = Number(route.distanceMeters);
  const duration =
    typeof route.duration === "string" ? route.duration.match(/^(\d+(?:\.\d+)?)s$/) : null;
  const encodedPolyline = route.polyline?.encodedPolyline;
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0 || !duration) return null;
  if (typeof encodedPolyline !== "string" || !encodedPolyline) return null;
  return {
    distanceMeters: Math.round(distanceMeters),
    durationSeconds: Math.round(Number(duration[1])),
    encodedPolyline,
  };
}

export function fieldRouteDecision(input: {
  now: Date;
  stored: StoredFieldRoute | null;
  occurrencePublicId: string;
  target: RouteTarget;
  origin: RouteLatLng;
  destinationPoint: RouteLatLng;
  offRoute?: boolean;
}): "call" | "cache" | "wait" {
  const stored = input.stored;
  if (!stored || input.offRoute) return "call";
  const elapsedMs = input.now.getTime() - stored.successAt.getTime();
  const windowOpen = elapsedMs >= fieldRouteConfig.minIntervalSeconds * 1000;
  const officerMeters = haversineDistanceMeters(
    input.origin.latitude,
    input.origin.longitude,
    stored.origin.latitude,
    stored.origin.longitude,
  );
  const destinationMeters = haversineDistanceMeters(
    input.destinationPoint.latitude,
    input.destinationPoint.longitude,
    stored.destinationPoint.latitude,
    stored.destinationPoint.longitude,
  );
  const sameTarget =
    stored.occurrencePublicId === input.occurrencePublicId &&
    stored.target === input.target;
  const destinationFollow =
    sameTarget && destinationMeters >= fieldRouteConfig.destinationMoveMeters;
  const anchorMoved =
    officerMeters >= fieldRouteConfig.minMoveMeters ||
    destinationMeters >= fieldRouteConfig.minMoveMeters;
  if (!sameTarget || destinationFollow) return "call";
  if (!windowOpen || !anchorMoved) return "cache";
  return "call";
}
