import { Prisma, type PrismaClient } from "@/generated/prisma/client";

import {
  GOOGLE_ROUTES_URL,
  fieldRouteConfig,
} from "@/config/field-route";
import { haversineDistanceMeters } from "@/lib/geo";
import { prisma } from "@/lib/prisma";
import { findFieldOfficerDevice } from "@/lib/field-officer-auth";
import { AppError } from "@/lib/errors";
import { readFieldOccurrenceMap } from "@/services/field-occurrences";
import {
  committedRouteStartedAt,
  decodeEncodedPolyline,
  fieldRouteDecision,
  googleRouteIntervalSeconds,
  googleRoutesCall,
  keptRouteStartedAt,
  resolveRoutingOrigin,
  parseGoogleRoutesBody,
  routeStartedAtAfterGoogleFailure,
  type RouteLatLng,
  type RouteTarget,
  type StoredFieldRoute,
} from "@/services/field-route-policy";
import { clearedFieldRouteData } from "@/services/field-support-track";
import { writeAuditLog } from "@/services/write-audit-log";

type RouteDb = PrismaClient | Prisma.TransactionClient;

export type GoogleRoutesCaller = (input: {
  fieldMask: string;
  body: ReturnType<typeof googleRoutesCall>["body"];
}) => Promise<{
  status: number;
  body: unknown;
  latencyMs?: number;
  missingKey?: boolean;
}>;

export type FieldRouteResult =
  | {
      available: true;
      distanceMeters: number;
      durationSeconds: number;
      points: RouteLatLng[];
      started: boolean;
    }
  | {
      available: false;
      reason: "stale" | "outside" | "limited" | "unavailable";
    };

async function clock(db: RouteDb) {
  const rows = await db.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}

function asPoints(value: unknown): RouteLatLng[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const points: RouteLatLng[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const latitude = Number((item as { latitude?: unknown }).latitude);
    const longitude = Number((item as { longitude?: unknown }).longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    points.push({ latitude, longitude });
  }
  return points;
}

function readStored(row: {
  routeSuccessAt: Date | null;
  routeOriginLatitude: number | null;
  routeOriginLongitude: number | null;
  routeDestinationLatitude: number | null;
  routeDestinationLongitude: number | null;
  routeTarget: string | null;
  routeOccurrencePublicId: string | null;
  routeDistanceMeters: number | null;
  routeDurationSeconds: number | null;
  routePoints: unknown;
}): StoredFieldRoute | null {
  const points = asPoints(row.routePoints);
  if (
    !row.routeSuccessAt ||
    row.routeOriginLatitude == null ||
    row.routeOriginLongitude == null ||
    row.routeDestinationLatitude == null ||
    row.routeDestinationLongitude == null ||
    (row.routeTarget !== "victim" && row.routeTarget !== "inmate") ||
    !row.routeOccurrencePublicId ||
    row.routeDistanceMeters == null ||
    row.routeDurationSeconds == null ||
    !points
  ) {
    return null;
  }
  return {
    successAt: row.routeSuccessAt,
    origin: {
      latitude: row.routeOriginLatitude,
      longitude: row.routeOriginLongitude,
    },
    destinationPoint: {
      latitude: row.routeDestinationLatitude,
      longitude: row.routeDestinationLongitude,
    },
    target: row.routeTarget,
    occurrencePublicId: row.routeOccurrencePublicId,
    distanceMeters: row.routeDistanceMeters,
    durationSeconds: row.routeDurationSeconds,
    points,
  };
}

async function claimSlot(officerId: string, db: RouteDb, intervalSeconds: number) {
  const rows = await db.$queryRaw<Array<{ routeSlotAt: Date }>>`
    UPDATE field_officer
    SET "routeSlotAt" = now()
    WHERE id = ${officerId}
      AND "removedAt" IS NULL
      AND (
        "routeSlotAt" IS NULL
        OR "routeSlotAt" <= now() - (${intervalSeconds} * interval '1 second')
      )
    RETURNING "routeSlotAt"
  `;
  return rows[0]?.routeSlotAt ?? null;
}

async function releaseSlot(officerId: string, db: RouteDb) {
  await db.$executeRaw`
    UPDATE field_officer
    SET "routeSlotAt" = "routeSuccessAt"
    WHERE id = ${officerId}
      AND "routeSuccessAt" IS DISTINCT FROM "routeSlotAt"
  `;
}

export async function callGoogleRoutes(input: {
  fieldMask: string;
  body: ReturnType<typeof googleRoutesCall>["body"];
}): Promise<{
  status: number;
  body: unknown;
  latencyMs: number;
  missingKey?: boolean;
}> {
  // Homologação sem secret. A variável de ambiente continua valendo se existir.
  const key =
    process.env.GOOGLE_ROUTES_API_KEY?.trim() ||
    "AIzaSyD78TXJJf0MZ0820nZyqtcii1S-NLfVPnE";
  if (!key) {
    return { status: 0, body: null, latencyMs: 0, missingKey: true };
  }
  const started = Date.now();
  try {
    const response = await fetch(GOOGLE_ROUTES_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": input.fieldMask,
      },
      body: JSON.stringify(input.body),
      signal: AbortSignal.timeout(8000),
    });
    const body = (await response.json().catch(() => null)) as unknown;
    return { status: response.status, body, latencyMs: Date.now() - started };
  } catch {
    return { status: 0, body: null, latencyMs: Date.now() - started };
  }
}

function ready(
  result: {
    distanceMeters: number;
    durationSeconds: number;
    points: RouteLatLng[];
  },
  started = false,
): FieldRouteResult {
  return { available: true, ...result, started };
}

export async function computeFieldRoute(
  deviceToken: string,
  input: {
    publicId: string;
    destination: RouteTarget;
    commit?: boolean;
    offRoute?: boolean;
    heading?: number;
    origin?: RouteLatLng & { accuracyMeters: number };
  },
  db: PrismaClient = prisma,
  google: GoogleRoutesCaller = callGoogleRoutes,
): Promise<FieldRouteResult> {
  const found = await findFieldOfficerDevice(deviceToken, db);
  if (!found) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }
  const officerId = found.fieldOfficer.id;
  const map = await readFieldOccurrenceMap(deviceToken, input.publicId, db);
  const point =
    input.destination === "victim"
      ? map.occurrence.victim
      : map.occurrence.aggressor;
  const officer = map.officer;

  const record = async (
    status: string,
    latencyMs: number,
  ) => {
    await writeAuditLog(
      {
        actorType: "DEVICE",
        action: "FIELD_OFFICER_ROUTE",
        entityType: "field_officer",
        entityId: officerId,
        metadata: {
          status,
          latencyMs,
          occurrencePublicId: input.publicId,
          destination: input.destination,
        },
      },
      db,
    );
  };

  const followingAggressor =
    input.destination === "inmate" && map.occurrence.pursuit;
  if (input.destination === "victim" && map.occurrence.violation === "left") {
    await record("outside", 0);
    return { available: false, reason: "outside" };
  }
  if (!officer?.current || !point?.current) {
    await record("stale", 0);
    return { available: false, reason: "stale" };
  }
  if (!point.inside && !followingAggressor) {
    await record("outside", 0);
    return { available: false, reason: "outside" };
  }

  const row = await db.fieldOfficer.findFirst({
    where: { id: officerId, removedAt: null },
    select: {
      routeSuccessAt: true,
      routeOriginLatitude: true,
      routeOriginLongitude: true,
      routeDestinationLatitude: true,
      routeDestinationLongitude: true,
      routeTarget: true,
      routeOccurrencePublicId: true,
      routeStartedAt: true,
      routeDistanceMeters: true,
      routeDurationSeconds: true,
      routePoints: true,
    },
  });
  if (!row) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }
  const stored = readStored(row);
  const now = await clock(db);
  const decision = fieldRouteDecision({
    now,
    stored,
    occurrencePublicId: input.publicId,
    target: input.destination,
    origin: officer,
    destinationPoint: point,
    offRoute: input.offRoute,
  });
  if (decision === "cache" && stored) {
    const kept = keptRouteStartedAt({
      destination: input.destination,
      occurrencePublicId: input.publicId,
      stored: row,
    });
    if (!input.commit) {
      await record("cache", 0);
      return ready(stored, false);
    }
    if (!kept) {
      await db.fieldOfficer.update({
        where: { id: officerId },
        data: {
          routeStartedAt: committedRouteStartedAt({
            now,
            destination: input.destination,
            occurrencePublicId: input.publicId,
            stored: row,
          }),
        },
      });
      await record("started", 0);
    } else {
      await record("cache", 0);
    }
    return ready(stored, true);
  }
  if (decision === "wait") {
    await record("limited", 0);
    return { available: false, reason: "limited" };
  }

  const destinationMeters =
    stored == null
      ? Number.POSITIVE_INFINITY
      : haversineDistanceMeters(
          point.latitude,
          point.longitude,
          stored.destinationPoint.latitude,
          stored.destinationPoint.longitude,
        );
  const sameTarget =
    stored != null &&
    stored.occurrencePublicId === input.publicId &&
    stored.target === input.destination;
  const followingDestination =
    sameTarget && destinationMeters >= fieldRouteConfig.destinationMoveMeters;
  const accompanimentActive =
    keptRouteStartedAt({
      destination: input.destination,
      occurrencePublicId: input.publicId,
      stored: row,
    }) != null;
  const claimed = await claimSlot(
    officerId,
    db,
    googleRouteIntervalSeconds({
      sameTarget,
      offRoute: input.offRoute === true,
      destinationMoved: followingDestination,
      target: input.destination,
      accompanimentActive,
    }),
  );
  if (!claimed) {
    await record("limited", 0);
    return { available: false, reason: "limited" };
  }

  const routingOrigin = resolveRoutingOrigin(officer, input.origin, input.offRoute === true);
  const call = googleRoutesCall(routingOrigin, point, input.heading);
  const response = await google(call);
  const latencyMs = response.latencyMs ?? 0;
  const parsed = response.missingKey ? null : parseGoogleRoutesBody(response.body);
  const points = parsed ? decodeEncodedPolyline(parsed.encodedPolyline) : [];
  if (!parsed || response.status !== 200 || points.length < 2) {
    await releaseSlot(officerId, db);
    const startedAt = routeStartedAtAfterGoogleFailure(row.routeStartedAt);
    if (startedAt?.getTime() !== row.routeStartedAt?.getTime()) {
      await db.fieldOfficer.update({
        where: { id: officerId },
        data: { routeStartedAt: startedAt },
      });
    }
    await record(response.missingKey ? "unavailable" : "error", latencyMs);
    return { available: false, reason: "unavailable" };
  }

  const kept = keptRouteStartedAt({
    destination: input.destination,
    occurrencePublicId: input.publicId,
    stored: row,
  });
  const startedAt = input.commit
    ? committedRouteStartedAt({
        now: claimed,
        destination: input.destination,
        occurrencePublicId: input.publicId,
        stored: row,
      })
    : kept;
  await db.fieldOfficer.update({
    where: { id: officerId },
    data: {
      routeSlotAt: claimed,
      routeSuccessAt: claimed,
      routeStartedAt: startedAt,
      routeOriginLatitude: routingOrigin.latitude,
      routeOriginLongitude: routingOrigin.longitude,
      routeDestinationLatitude: point.latitude,
      routeDestinationLongitude: point.longitude,
      routeTarget: input.destination,
      routeOccurrencePublicId: input.publicId,
      routeDistanceMeters: parsed.distanceMeters,
      routeDurationSeconds: parsed.durationSeconds,
      routePoints: points,
    },
  });
  await record(input.commit && !kept ? "started" : "ok", latencyMs);
  return ready(
    {
      distanceMeters: parsed.distanceMeters,
      durationSeconds: parsed.durationSeconds,
      points,
    },
    input.commit === true,
  );
}

export async function releaseFieldRoute(
  deviceToken: string,
  reason: "cancelou" | "saiu" = "saiu",
  db: PrismaClient = prisma,
) {
  const found = await findFieldOfficerDevice(deviceToken, db);
  if (!found) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }
  const current = await db.fieldOfficer.findFirst({
    where: { id: found.fieldOfficer.id, removedAt: null },
    select: {
      routeStartedAt: true,
      routeTarget: true,
      routeOccurrencePublicId: true,
    },
  });
  await db.fieldOfficer.update({
    where: { id: found.fieldOfficer.id },
    data: clearedFieldRouteData(),
  });
  if (!current?.routeStartedAt) return;
  await writeAuditLog(
    {
      actorType: "DEVICE",
      action: "FIELD_OFFICER_ROUTE",
      entityType: "field_officer",
      entityId: found.fieldOfficer.id,
      metadata: {
        status: "released",
        reason,
        occurrencePublicId: current.routeOccurrencePublicId,
        destination: current.routeTarget,
      },
    },
    db,
  );
}
