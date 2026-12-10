import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { databaseNow } from "@/lib/database-clock";
import { haversineDistanceMeters } from "@/lib/geo";
import { prisma } from "@/lib/prisma";
import {
  OFFICER_USABLE_ACCURACY_METERS,
  officerFixIsCurrent,
} from "@/services/field-officer-location";
import {
  selectCurrentInmateFix,
  victimInmateCandidate,
  type InmateSourceFix,
} from "@/services/inmate-fix";
import { freshInmatePhoneFix } from "@/services/inmate-phone-fix";
import {
  distanceIsCurrent,
  expectedIntervalSeconds,
  listedAsSilent,
  signalOnBoard,
  zoneFromLookup,
  zoneOnBoard,
  type DeviceSignal,
} from "@/services/proximity-policy";
import {
  activeRouteLinks,
  expireStaleFieldRoutes,
  listBoardTrails,
  listPostViolationPursuits,
} from "@/services/field-support-track";
import type {
  OperationsOfficer,
  OperationsOfficerTrail,
  OperationsPoint,
  OperationsPursuitLink,
  OperationsTrack,
  OperationsZone,
} from "@/types/operations";

export type { OperationsPoint, OperationsTrack, OperationsZone };

const STATE_RANK: Record<string, number> = {
  VIOLATING: 0,
  PENDING_VIOLATION: 1,
  PENDING_SAFE: 2,
  SAFE: 3,
};

const boardInclude = {
  victim: { select: { fullName: true, phone: true } },
  inmate: {
    select: {
      fullName: true,
      externalInmateId: true,
      simulatedLocation: {
        select: { latitude: true, longitude: true, updatedAt: true },
      },
      devices: {
        where: { status: "ACTIVE" as const },
        orderBy: { receivedAt: "desc" as const },
        take: 1,
        select: {
          latitude: true,
          longitude: true,
          recordedAt: true,
          receivedAt: true,
          gpsOffAt: true,
        },
      },
    },
  },
  victimLocations: {
    orderBy: { recordedAt: "desc" as const },
    take: 1,
    select: {
      latitude: true,
      longitude: true,
      recordedAt: true,
    },
  },
  alerts: {
    where: { status: "OPEN" as const },
    orderBy: { openedAt: "desc" as const },
    take: 1,
    select: {
      id: true,
      inmateLatitude: true,
      inmateLongitude: true,
      updatedAt: true,
    },
  },
  devices: {
    where: { status: "ACTIVE" as const },
    orderBy: { lastSeenAt: "desc" as const },
    take: 1,
    select: { lastSeenAt: true, backgroundEnabled: true },
  },
};

async function queryBoardOrders(orderId?: string) {
  return prisma.protectionOrder.findMany({
    where: {
      status: "ACTIVE",
      ...(orderId ? { id: orderId } : {}),
    },
    include: boardInclude,
  });
}

function buildTracks(
  orders: Awaited<ReturnType<typeof queryBoardOrders>>,
  now: Date,
): OperationsTrack[] {
  const tracks = orders.flatMap((order) => {
    if (!order.victim || !order.inmate) return [];

    const lastVictim = order.victimLocations[0] ?? null;
    const simVictim =
      order.isSimulation &&
      order.simVictimLatitude != null &&
      order.simVictimLongitude != null
        ? {
            latitude: order.simVictimLatitude,
            longitude: order.simVictimLongitude,
            recordedAt: (order.simVictimAt ?? order.updatedAt).toISOString(),
          }
        : null;
    const victimLocation: OperationsPoint | null = simVictim
      ? simVictim
      : lastVictim
        ? {
            latitude: lastVictim.latitude,
            longitude: lastVictim.longitude,
            recordedAt: lastVictim.recordedAt.toISOString(),
          }
        : null;

    const mockInmate = order.isSimulation
      ? order.inmate.simulatedLocation
      : undefined;
    const openAlert = order.alerts[0];

    let inmateLocation: OperationsPoint | null = null;
    if (mockInmate) {
      inmateLocation = {
        latitude: mockInmate.latitude,
        longitude: mockInmate.longitude,
        recordedAt: mockInmate.updatedAt.toISOString(),
      };
    } else if (
      order.lastInmateLatitude != null &&
      order.lastInmateLongitude != null
    ) {
      inmateLocation = {
        latitude: order.lastInmateLatitude,
        longitude: order.lastInmateLongitude,
        recordedAt: (
          order.lastInmateAt ??
          order.lastCheckAt ??
          order.updatedAt
        ).toISOString(),
      };
    } else if (
      openAlert &&
      openAlert.inmateLatitude != null &&
      openAlert.inmateLongitude != null
    ) {
      inmateLocation = {
        latitude: openAlert.inmateLatitude,
        longitude: openAlert.inmateLongitude,
        recordedAt: openAlert.updatedAt.toISOString(),
      };
    }

    let distance = order.lastDistanceM;
    if (
      (distance == null || !Number.isFinite(distance)) &&
      victimLocation &&
      inmateLocation
    ) {
      distance = haversineDistanceMeters(
        victimLocation.latitude,
        victimLocation.longitude,
        inmateLocation.latitude,
        inmateLocation.longitude,
      );
    }

    const distanceMeters =
      distance != null && Number.isFinite(distance) ? distance : null;
    const zone = zoneFromLookup({
      lookupStatus: order.lookupStatus,
      geofenceState: order.geofenceState,
      distanceMeters:
        order.lookupStatus === "OUT_OF_WINDOW" &&
        order.geofenceState !== "VIOLATING" &&
        order.geofenceState !== "PENDING_SAFE"
          ? null
          : distanceMeters,
      radiusMeters: order.radiusMeters,
      watchRadiusMeters: order.watchRadiusMeters,
    });
    const shownDistance =
      zone === "clear" && order.lookupStatus === "OUT_OF_WINDOW"
        ? null
        : distanceMeters;
    const device = order.devices[0] ?? null;
    const lastContactAt = order.lastContactAt ?? device?.lastSeenAt ?? null;
    const signal: DeviceSignal = signalOnBoard({
      hasActiveDevice: device != null,
      now,
      lastContactAt,
      lastGpsAt: order.lastGpsAt,
      gpsOffAt: order.gpsOffAt,
      expectedSeconds: expectedIntervalSeconds(zone),
      backgroundEnabled: device?.backgroundEnabled ?? null,
    });

    if (zone === "clear") {
      inmateLocation = null;
    }

    const phoneDevice = order.inmate.devices[0] ?? null;
    const phoneFix = phoneDevice
      ? freshInmatePhoneFix({
          now,
          latitude: phoneDevice.latitude,
          longitude: phoneDevice.longitude,
          recordedAt: phoneDevice.recordedAt,
          receivedAt: phoneDevice.receivedAt,
          gpsOffAt: phoneDevice.gpsOffAt,
        })
      : null;
    const phoneLocation: OperationsPoint | null = phoneFix
      ? {
          latitude: phoneFix.latitude,
          longitude: phoneFix.longitude,
          recordedAt: phoneFix.recordedAt.toISOString(),
        }
      : null;

    return {
      orderId: order.id,
      publicId: order.publicId,
      judicialRef: order.judicialRef,
      radiusMeters: order.radiusMeters,
      watchRadiusMeters: order.watchRadiusMeters,
      geofenceState: order.geofenceState,
      zone,
      lastDistanceM: shownDistance,
      lastCheckAt: order.lastCheckAt?.toISOString() ?? null,
      lastContactAt: lastContactAt?.toISOString() ?? null,
      lastGpsAt: order.lastGpsAt?.toISOString() ?? null,
      lookupStatus: order.lookupStatus,
      signal,
      locationGap: order.locationGap,
      distanceFresh: distanceIsCurrent({
        signal,
        lookupStatus: order.lookupStatus,
      }),
      victim: {
        name: order.victim.fullName,
        phone: order.victim.phone,
        location: victimLocation,
      },
      inmate: {
        name: order.inmate.fullName,
        phone: null,
        location: inmateLocation,
        phoneLocation,
      },
      alertId: openAlert?.id ?? null,
    } satisfies OperationsTrack;
  });

  tracks.sort((a, b) => {
    const rankA = STATE_RANK[a.geofenceState] ?? 9;
    const rankB = STATE_RANK[b.geofenceState] ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    return (b.lastCheckAt ?? "").localeCompare(a.lastCheckAt ?? "");
  });

  return tracks;
}

type BoardDb = PrismaClient | Prisma.TransactionClient;

async function boardClock(db: BoardDb) {
  const rows = await db.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}

export async function listOperationsOfficers(
  db: BoardDb = prisma,
): Promise<OperationsOfficer[]> {
  const [rows, now] = await Promise.all([
    db.fieldOfficer.findMany({
      where: {
        removedAt: null,
        latitude: { not: null },
        longitude: { not: null },
      },
      select: {
        id: true,
        fullName: true,
        radiusMeters: true,
        statewide: true,
        latitude: true,
        longitude: true,
        accuracyMeters: true,
        recordedAt: true,
        lastContactAt: true,
        gpsOffAt: true,
      },
    }),
    boardClock(db),
  ]);

  return rows.flatMap((row) => {
    if (row.latitude == null || row.longitude == null || !row.recordedAt) return [];
    return {
      id: row.id,
      name: row.fullName,
      radiusMeters: row.radiusMeters,
      statewide: row.statewide,
      current: officerFixIsCurrent({
        now,
        lastContactAt: row.lastContactAt,
        recordedAt: row.recordedAt,
        accuracyMeters: row.accuracyMeters,
        radiusMeters: row.statewide
          ? Math.max(row.radiusMeters, OFFICER_USABLE_ACCURACY_METERS)
          : row.radiusMeters,
        gpsOffAt: row.gpsOffAt,
      }),
      latitude: row.latitude,
      longitude: row.longitude,
      recordedAt: row.recordedAt.toISOString(),
    };
  });
}

export function placeOperationalInmate(
  track: OperationsTrack,
  input: {
    now: Date;
    lookupStatus: string;
    latitude: number | null;
    longitude: number | null;
    recordedAt: Date | null;
    inmateRouteActive: boolean;
    officerFix: InmateSourceFix | null;
  },
): OperationsTrack {
  const selected = selectCurrentInmateFix({
    now: input.now,
    victim: victimInmateCandidate({
      lookupStatus: input.lookupStatus,
      latitude: input.latitude,
      longitude: input.longitude,
      recordedAt: input.recordedAt,
    }),
    officer: input.inmateRouteActive ? input.officerFix : null,
  });
  return {
    ...track,
    inmate: {
      ...track.inmate,
      location: selected
        ? {
            latitude: selected.latitude,
            longitude: selected.longitude,
            recordedAt: selected.recordedAt.toISOString(),
          }
        : null,
    },
  };
}

function flagPostViolationPursuits(
  tracks: OperationsTrack[],
  pursuits: Array<{ orderId: string }>,
) {
  const ids = new Set(pursuits.map((pursuit) => pursuit.orderId));
  return tracks.map((track) =>
    ids.has(track.orderId) ? { ...track, supportPursuit: true as const } : track,
  );
}

async function applyOperationalInmates(
  orders: Awaited<ReturnType<typeof queryBoardOrders>>,
  tracks: OperationsTrack[],
  now: Date,
) {
  const routes = await prisma.fieldOfficer.findMany({
    where: {
      removedAt: null,
      routeStartedAt: { not: null },
      routeTarget: "inmate",
      routeOccurrencePublicId: { in: orders.map((order) => order.publicId) },
    },
    select: { routeOccurrencePublicId: true },
  });
  const active = new Set(
    routes.flatMap((route) =>
      route.routeOccurrencePublicId ? [route.routeOccurrencePublicId] : [],
    ),
  );
  const routedIds = orders.flatMap((order) =>
    active.has(order.publicId) ? [order.id] : [],
  );
  const points =
    routedIds.length === 0
      ? []
      : await prisma.pursuitInmatePoint.findMany({
          where: { protectionOrderId: { in: routedIds } },
          orderBy: { recordedAt: "desc" as const },
          distinct: ["protectionOrderId"],
          select: {
            protectionOrderId: true,
            latitude: true,
            longitude: true,
            recordedAt: true,
          },
        });
  const officerByOrder = new Map(
    points.map((point) => [
      point.protectionOrderId,
      {
        latitude: point.latitude,
        longitude: point.longitude,
        recordedAt: point.recordedAt,
      },
    ]),
  );
  const byId = new Map(orders.map((order) => [order.id, order]));
  return tracks.map((track) => {
    const order = byId.get(track.orderId);
    if (!order) return track;
    const inmateRouteActive = active.has(order.publicId);
    const hasVictimFix =
      order.lastInmateLatitude != null && order.lastInmateLongitude != null;
    if (!inmateRouteActive && !hasVictimFix) return track;
    if (track.zone === "clear" && track.supportPursuit !== true) return track;
    return placeOperationalInmate(track, {
      now,
      lookupStatus: order.lookupStatus,
      latitude: order.lastInmateLatitude,
      longitude: order.lastInmateLongitude,
      recordedAt: order.lastInmateAt,
      inmateRouteActive,
      officerFix: inmateRouteActive ? (officerByOrder.get(order.id) ?? null) : null,
    });
  });
}

async function attachActiveRoutes(tracks: OperationsTrack[], now: Date) {
  const routed = await prisma.fieldOfficer.findMany({
    where: {
      removedAt: null,
      routeStartedAt: { not: null },
      routeSuccessAt: { not: null },
      routeOccurrencePublicId: { not: null },
      routeTarget: { in: ["victim", "inmate"] },
    },
    select: {
      id: true,
      routeTarget: true,
      routeOccurrencePublicId: true,
      routeSuccessAt: true,
      routeStartedAt: true,
      lastContactAt: true,
      recordedAt: true,
    },
  });
  const pursuitLinks = activeRouteLinks({
    now,
    officers: routed,
    orders: tracks.map((track) => ({
      orderId: track.orderId,
      publicId: track.publicId,
      victim: track.victim.location,
      inmate: track.inmate.location,
    })),
  });
  const linked = new Set(pursuitLinks.map((link) => link.orderId));
  return {
    tracks: tracks.map((track) =>
      linked.has(track.orderId) ? { ...track, supportPursuit: true } : track,
    ),
    pursuitLinks,
  };
}

export async function getOperationsBoard(options?: {
  includeClear?: boolean;
}): Promise<{
  tracks: OperationsTrack[];
  officers: OperationsOfficer[];
  officerTrails: OperationsOfficerTrail[];
  pursuitLinks: OperationsPursuitLink[];
  violatingCount: number;
  watchCount: number;
  clearCount: number;
  monitoredCount: number;
  silentCount: number;
  signals: OperationsTrack[];
}> {
  const now = await databaseNow();
  await expireStaleFieldRoutes(now);
  const [orders, officers, pursuits] = await Promise.all([
    queryBoardOrders(),
    listOperationsOfficers(),
    listPostViolationPursuits(),
  ]);
  const shown = buildTracks(orders, now).map((track) => ({
    ...track,
    zone: zoneOnBoard(track.zone, track.signal),
  }));
  const placed = await applyOperationalInmates(
    orders,
    flagPostViolationPursuits(shown, pursuits),
    now,
  );
  const routed = await attachActiveRoutes(placed, now);
  const tracks = routed.tracks;
  const visible = options?.includeClear
    ? tracks
    : tracks.filter((track) => track.zone !== "clear" || track.supportPursuit);
  const signals = tracks.filter((track) => listedAsSilent(track.signal));
  const postViolationOrderIds = new Set(
    pursuits
      .filter((pursuit) => pursuit.inmateRoute)
      .map((pursuit) => pursuit.orderId),
  );
  const officerTrails = await listBoardTrails(
    visible.map((track) => track.orderId),
    postViolationOrderIds,
  );
  const pursuitLinks = routed.pursuitLinks.filter((link) =>
    visible.some((track) => track.orderId === link.orderId),
  );

  return {
    tracks: visible,
    officers,
    officerTrails,
    pursuitLinks,
    violatingCount: tracks.filter((track) => track.zone === "violation").length,
    watchCount: tracks.filter((track) => track.zone === "watch").length,
    clearCount: tracks.filter((track) => track.zone === "clear").length,
    monitoredCount: tracks.length,
    silentCount: signals.length,
    signals,
  };
}

export async function getOperationsTrack(orderId: string) {
  const now = await databaseNow();
  await expireStaleFieldRoutes(now);
  const [orders, officers, pursuits] = await Promise.all([
    queryBoardOrders(orderId),
    listOperationsOfficers(),
    listPostViolationPursuits(),
  ]);
  const shown = buildTracks(orders, now).map((track) => ({
    ...track,
    zone: zoneOnBoard(track.zone, track.signal),
  }));
  const placed = await applyOperationalInmates(
    orders,
    flagPostViolationPursuits(shown, pursuits),
    now,
  );
  const routed = await attachActiveRoutes(placed, now);
  const track = routed.tracks[0] ?? null;
  if (!track) return null;
  const postViolationOrderIds = new Set(
    pursuits
      .filter((pursuit) => pursuit.inmateRoute)
      .map((pursuit) => pursuit.orderId),
  );
  const officerTrails = await listBoardTrails(
    [track.orderId],
    postViolationOrderIds,
  );
  return {
    track,
    officers,
    officerTrails,
    pursuitLinks: routed.pursuitLinks.filter((link) => link.orderId === track.orderId),
  };
}
