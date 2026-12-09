import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { pointInGoias } from "@/lib/goias";
import { haversineDistanceMeters } from "@/lib/geo";
import { prisma } from "@/lib/prisma";
import { violationBlocksClosure } from "@/lib/protection-order-violation";
import { findFieldOfficerDevice } from "@/lib/field-officer-auth";
import { AppError, NotFoundError } from "@/lib/errors";
import {
  OFFICER_USABLE_ACCURACY_METERS,
  officerFixIsCurrent,
} from "@/services/field-officer-location";
import {
  selectCurrentInmateFix,
  victimInmateCandidate,
  type InmateSourceFix,
} from "@/services/inmate-fix";
import {
  assessDeviceSignal,
  monitoringIntervals,
  type DeviceSignal,
} from "@/services/proximity-policy";

type OccurrenceDb = PrismaClient | Prisma.TransactionClient;

export type OccurrenceSide = "victim" | "aggressor" | "both";

type Point = {
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
};

export function pointInsideOfficerRadius(input: {
  officerLatitude: number;
  officerLongitude: number;
  officerAccuracyMeters: number;
  radiusMeters: number;
  point: Point;
}) {
  const distance = haversineDistanceMeters(
    input.officerLatitude,
    input.officerLongitude,
    input.point.latitude,
    input.point.longitude,
  );
  const pointAccuracy =
    input.point.accuracyMeters != null &&
    Number.isFinite(input.point.accuracyMeters) &&
    input.point.accuracyMeters > 0
      ? input.point.accuracyMeters
      : 0;
  return distance + input.officerAccuracyMeters + pointAccuracy <= input.radiusMeters;
}

export function officerCoversPoint(input: {
  statewide: boolean;
  officerLatitude: number;
  officerLongitude: number;
  officerAccuracyMeters: number;
  radiusMeters: number;
  point: Point;
}) {
  if (input.statewide) {
    return pointInGoias(input.point.latitude, input.point.longitude);
  }
  return pointInsideOfficerRadius(input);
}

export function includeOccurrence(input: {
  officerCurrent: boolean;
  violationOpen: boolean;
  victimValid: boolean;
  victimInside: boolean;
  aggressorValid: boolean;
  aggressorInside: boolean;
}) {
  if (!input.officerCurrent || !input.violationOpen) return false;
  const victim = input.victimValid && input.victimInside;
  const aggressor = input.aggressorValid && input.aggressorInside;
  return victim || aggressor;
}

export function occurrenceSide(input: {
  victim: boolean;
  aggressor: boolean;
}): OccurrenceSide | null {
  if (input.victim && input.aggressor) return "both";
  if (input.victim) return "victim";
  if (input.aggressor) return "aggressor";
  return null;
}

function victimSignal(input: {
  now: Date;
  lastContactAt: Date | null;
  lastGpsAt: Date | null;
  gpsOffAt: Date | null;
  backgroundEnabled: boolean | null;
}): DeviceSignal {
  return assessDeviceSignal({
    now: input.now,
    lastContactAt: input.lastContactAt,
    lastGpsAt: input.lastGpsAt,
    gpsOffAt: input.gpsOffAt,
    expectedSeconds: monitoringIntervals.farSeconds,
    backgroundEnabled: input.backgroundEnabled,
  });
}

const orderSelect = {
  id: true,
  publicId: true,
  judicialRef: true,
  isSimulation: true,
  geofenceState: true,
  lookupStatus: true,
  lastContactAt: true,
  lastGpsAt: true,
  gpsOffAt: true,
  simVictimLatitude: true,
  simVictimLongitude: true,
  lastInmateLatitude: true,
  lastInmateLongitude: true,
  lastInmateAt: true,
  victim: { select: { fullName: true } },
  inmate: {
    select: {
      fullName: true,
      simulatedLocation: { select: { latitude: true, longitude: true } },
    },
  },
  devices: {
    where: { status: "ACTIVE" as const },
    orderBy: { lastSeenAt: "desc" as const },
    take: 1,
    select: { backgroundEnabled: true, lastSeenAt: true },
  },
  victimLocations: {
    orderBy: { recordedAt: "desc" as const },
    take: 1,
    select: { latitude: true, longitude: true, accuracyMeters: true },
  },
} satisfies Prisma.ProtectionOrderSelect;

type ListedOrder = Prisma.ProtectionOrderGetPayload<{ select: typeof orderSelect }>;

type LoadedOfficer = {
  current: boolean;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  radiusMeters: number;
  statewide: boolean;
};

export type FieldMapPoint = {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  current: boolean;
  inside: boolean;
};

function placed(
  officer: LoadedOfficer,
  point: Point | null,
  valid: boolean,
): FieldMapPoint | null {
  if (!point) return null;
  const officerLatitude = officer.latitude;
  const officerLongitude = officer.longitude;
  const officerAccuracyMeters = officer.accuracyMeters;
  const inside =
    officer.current &&
    valid &&
    officerLatitude != null &&
    officerLongitude != null &&
    officerAccuracyMeters != null &&
    officerCoversPoint({
      statewide: officer.statewide,
      officerLatitude,
      officerLongitude,
      officerAccuracyMeters,
      radiusMeters: officer.radiusMeters,
      point,
    });
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    accuracyMeters:
      point.accuracyMeters != null && Number.isFinite(point.accuracyMeters)
        ? point.accuracyMeters
        : null,
    current: valid,
    inside,
  };
}

function classifyOrder(
  order: ListedOrder,
  officer: LoadedOfficer,
  now: Date,
  officerInmate: InmateSourceFix | null,
) {
  const device = order.devices[0] ?? null;
  const signal = victimSignal({
    now,
    lastContactAt: order.lastContactAt ?? device?.lastSeenAt ?? null,
    lastGpsAt: order.lastGpsAt,
    gpsOffAt: order.gpsOffAt,
    backgroundEnabled: device?.backgroundEnabled ?? null,
  });
  const storedVictim = order.victimLocations[0] ?? null;
  const victimPoint =
    order.isSimulation &&
    order.simVictimLatitude != null &&
    order.simVictimLongitude != null
      ? {
          latitude: order.simVictimLatitude,
          longitude: order.simVictimLongitude,
          accuracyMeters: null,
        }
      : storedVictim;
  const victimValid = signal === "ok" && victimPoint != null;
  const simulatedInmate = order.inmate.simulatedLocation;
  const storedInmate =
    order.lastInmateLatitude != null && order.lastInmateLongitude != null
      ? {
          latitude: order.lastInmateLatitude,
          longitude: order.lastInmateLongitude,
        }
      : order.isSimulation && simulatedInmate
        ? {
            latitude: simulatedInmate.latitude,
            longitude: simulatedInmate.longitude,
          }
        : null;
  const selected = selectCurrentInmateFix({
    now,
    victim: victimInmateCandidate({
      lookupStatus: order.lookupStatus,
      latitude: order.lastInmateLatitude,
      longitude: order.lastInmateLongitude,
      recordedAt: order.lastInmateAt,
    }),
    officer: officerInmate,
  });
  const aggressorPoint = selected
    ? { latitude: selected.latitude, longitude: selected.longitude }
    : storedInmate;
  const aggressorValid =
    selected != null ||
    (storedInmate != null &&
      order.lastInmateLatitude == null &&
      order.lookupStatus === "OK");
  const victim = placed(officer, victimPoint, victimValid);
  const aggressor = placed(officer, aggressorPoint, aggressorValid);
  const side = occurrenceSide({
    victim: Boolean(victim?.inside),
    aggressor: Boolean(aggressor?.inside),
  });
  const included = includeOccurrence({
    officerCurrent: officer.current,
    violationOpen: violationBlocksClosure(order.geofenceState),
    victimValid,
    victimInside: Boolean(victim?.inside),
    aggressorValid,
    aggressorInside: Boolean(aggressor?.inside),
  });
  return {
    publicId: order.publicId,
    judicialRef: order.judicialRef,
    victimName: order.victim.fullName,
    aggressorName: order.inmate.fullName,
    included,
    includedBy: side,
    victim,
    aggressor,
    aggressorSimulated: order.isSimulation,
  };
}

async function loadOfficer(deviceToken: string, db: OccurrenceDb) {
  const found = await findFieldOfficerDevice(deviceToken, db);
  if (!found) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }
  const now = await clock(db);
  const officer = await db.fieldOfficer.findFirst({
    where: { id: found.fieldOfficer.id, removedAt: null },
    select: {
      latitude: true,
      longitude: true,
      accuracyMeters: true,
      radiusMeters: true,
      statewide: true,
      recordedAt: true,
      lastContactAt: true,
      gpsOffAt: true,
      routeTarget: true,
      routeOccurrencePublicId: true,
      routeStartedAt: true,
    },
  });
  if (!officer) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }
  const current = officerFixIsCurrent({
    now,
    lastContactAt: officer.lastContactAt,
    recordedAt: officer.recordedAt,
    accuracyMeters: officer.accuracyMeters,
    radiusMeters: officer.statewide
      ? Math.max(officer.radiusMeters, OFFICER_USABLE_ACCURACY_METERS)
      : officer.radiusMeters,
    gpsOffAt: officer.gpsOffAt,
  });
  return {
    now,
    officer: {
      current,
      latitude: officer.latitude,
      longitude: officer.longitude,
      accuracyMeters: officer.accuracyMeters,
      radiusMeters: officer.radiusMeters,
      statewide: officer.statewide,
    } satisfies LoadedOfficer,
    pursuitOccurrencePublicId:
      officer.routeStartedAt &&
      officer.routeTarget === "inmate" &&
      officer.routeOccurrencePublicId
        ? officer.routeOccurrencePublicId
        : null,
  };
}

async function officerInmateFixes(
  db: OccurrenceDb,
  orders: Array<{ id: string; publicId: string }>,
) {
  const fixes = new Map<string, InmateSourceFix>();
  if (orders.length === 0) return fixes;
  const routes = await db.fieldOfficer.findMany({
    where: {
      removedAt: null,
      routeStartedAt: { not: null },
      routeTarget: "inmate",
      routeOccurrencePublicId: { in: orders.map((item) => item.publicId) },
    },
    select: { routeOccurrencePublicId: true },
  });
  const active = new Set(
    routes.flatMap((route) =>
      route.routeOccurrencePublicId ? [route.routeOccurrencePublicId] : [],
    ),
  );
  const orderIds = orders.flatMap((item) =>
    active.has(item.publicId) ? [item.id] : [],
  );
  if (orderIds.length === 0) return fixes;
  const points = await db.pursuitInmatePoint.findMany({
    where: { protectionOrderId: { in: orderIds } },
    orderBy: { recordedAt: "desc" },
    distinct: ["protectionOrderId"],
    select: {
      protectionOrderId: true,
      latitude: true,
      longitude: true,
      recordedAt: true,
    },
  });
  for (const point of points) {
    fixes.set(point.protectionOrderId, {
      latitude: point.latitude,
      longitude: point.longitude,
      recordedAt: point.recordedAt,
    });
  }
  return fixes;
}

async function clock(db: OccurrenceDb) {
  const rows = await db.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}

function officerPayload(officer: LoadedOfficer) {
  if (
    officer.latitude == null ||
    officer.longitude == null ||
    officer.accuracyMeters == null
  ) {
    return null;
  }
  return {
    latitude: officer.latitude,
    longitude: officer.longitude,
    accuracyMeters: officer.accuracyMeters,
    radiusMeters: officer.statewide ? 0 : officer.radiusMeters,
    statewide: officer.statewide,
    current: officer.current,
  };
}

export async function listFieldOccurrences(
  deviceToken: string,
  db: PrismaClient = prisma,
) {
  const { now, officer } = await loadOfficer(deviceToken, db);
  if (!officer.current || !officerPayload(officer)) {
    return { current: false, occurrences: [] };
  }

  const orders = await db.protectionOrder.findMany({
    where: {
      status: "ACTIVE",
      geofenceState: { in: ["VIOLATING", "PENDING_SAFE"] },
    },
    select: orderSelect,
  });

  const officerFixes = await officerInmateFixes(db, orders);
  const occurrences = orders.flatMap((order) => {
    const classified = classifyOrder(
      order,
      officer,
      now,
      officerFixes.get(order.id) ?? null,
    );
    if (!classified.included || !classified.includedBy) return [];
    return {
      publicId: classified.publicId,
      judicialRef: classified.judicialRef,
      victimName: classified.victimName,
      aggressorName: classified.aggressorName,
      includedBy: classified.includedBy,
    };
  });

  return { current: true, occurrences };
}

export async function readFieldOccurrenceMap(
  deviceToken: string,
  publicId: string,
  db: PrismaClient = prisma,
) {
  const { now, officer, pursuitOccurrencePublicId } = await loadOfficer(
    deviceToken,
    db,
  );
  const pursuit = pursuitOccurrencePublicId === publicId;
  const order = await db.protectionOrder.findFirst({
    where: { publicId, status: "ACTIVE" },
    select: orderSelect,
  });
  const violationOpen = order
    ? violationBlocksClosure(order.geofenceState)
    : false;
  if (!order || (!violationOpen && !pursuit)) {
    throw new NotFoundError("Ocorrência não encontrada");
  }
  const officerFixes = await officerInmateFixes(db, [order]);
  const classified = classifyOrder(
    order,
    officer,
    now,
    officerFixes.get(order.id) ?? null,
  );
  return {
    officer: officerPayload(officer),
    occurrence: {
      ...classified,
      violation: violationOpen ? ("open" as const) : ("left" as const),
      pursuit,
    },
  };
}
