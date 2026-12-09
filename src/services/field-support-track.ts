import { Prisma, type PrismaClient } from "@/generated/prisma/client";

import { localizarDetento } from "@/integrations/ankle-monitor";
import {
  AnkleMonitorApiError,
  AnkleMonitorTimeoutError,
  InmateOutOfWindowError,
} from "@/integrations/ankle-monitor/errors";
import { haversineDistanceMeters } from "@/lib/geo";
import { reportRouteLinks } from "@/lib/support-clock";
import { violationBlocksClosure } from "@/lib/protection-order-violation";
import { prisma } from "@/lib/prisma";
import { officerCoversPoint } from "@/services/field-occurrences";
import { writeAuditLog } from "@/services/write-audit-log";
import { OFFICER_CURRENT_WINDOW_MS } from "@/services/field-officer-location";
import {
  shouldLookupInmateFromOfficer,
  victimInmateCandidate,
  type InmateSourceFix,
} from "@/services/inmate-fix";

type SupportDb = PrismaClient | Prisma.TransactionClient;

const MOVE_METERS = 1;

export type SupportLatLng = {
  latitude: number;
  longitude: number;
};

export type SupportPhase = "NEARBY" | "PURSUIT";

/** Contato e ponto dentro da janela já usada para o policial. Precisão não entra aqui. */
export function clearedFieldRouteData() {
  return {
    routeSlotAt: null,
    routeSuccessAt: null,
    routeStartedAt: null,
    routeOriginLatitude: null,
    routeOriginLongitude: null,
    routeDestinationLatitude: null,
    routeDestinationLongitude: null,
    routeTarget: null,
    routeOccurrencePublicId: null,
    routeDistanceMeters: null,
    routeDurationSeconds: null,
    routePoints: Prisma.DbNull,
  };
}

export async function expireStaleFieldRoutes(
  now: Date,
  db: PrismaClient = prisma,
) {
  const officers = await db.fieldOfficer.findMany({
    where: { removedAt: null, routeStartedAt: { not: null } },
    select: {
      id: true,
      lastContactAt: true,
      recordedAt: true,
      routeTarget: true,
      routeOccurrencePublicId: true,
    },
  });
  const stale = officers.filter(
    (officer) =>
      !routeFollowIsLive({
        now,
        lastContactAt: officer.lastContactAt,
        recordedAt: officer.recordedAt,
      }),
  );
  if (stale.length === 0) return;
  const staleIds = stale.map((officer) => officer.id);
  for (const officer of stale) {
    await writeAuditLog(
      {
        actorType: "SYSTEM",
        action: "FIELD_OFFICER_ROUTE",
        entityType: "field_officer",
        entityId: officer.id,
        metadata: {
          status: "released",
          reason: "ficou sem contato",
          occurrencePublicId: officer.routeOccurrencePublicId,
          destination: officer.routeTarget,
        },
      },
      db,
    );
  }
  const cutoff = new Date(now.getTime() - OFFICER_CURRENT_WINDOW_MS);
  await db.fieldOfficer.updateMany({
    where: {
      id: { in: staleIds },
      routeStartedAt: { not: null },
      OR: [
        { lastContactAt: null },
        { recordedAt: null },
        { lastContactAt: { lt: cutoff } },
        { recordedAt: { lt: cutoff } },
        { lastContactAt: { gt: now } },
        { recordedAt: { gt: now } },
      ],
    },
    data: clearedFieldRouteData(),
  });
}

export function routeFollowIsLive(input: {
  now: Date;
  lastContactAt: Date | null;
  recordedAt: Date | null;
}) {
  if (!input.lastContactAt || !input.recordedAt) return false;
  const contactAge = input.now.getTime() - input.lastContactAt.getTime();
  const fixAge = input.now.getTime() - input.recordedAt.getTime();
  if (contactAge < 0 || contactAge > OFFICER_CURRENT_WINDOW_MS) return false;
  if (fixAge < 0 || fixAge > OFFICER_CURRENT_WINDOW_MS) return false;
  return true;
}

export function activeRouteDestination(input: {
  target: "victim" | "inmate";
  victim: SupportLatLng | null;
  inmate: SupportLatLng | null;
}) {
  if (input.target === "victim") return input.victim;
  return input.inmate;
}

export function activeRouteLinks(input: {
  now: Date;
  officers: Array<{
    id: string;
    routeTarget: string | null;
    routeOccurrencePublicId: string | null;
    routeSuccessAt: Date | null;
    routeStartedAt: Date | null;
    lastContactAt: Date | null;
    recordedAt: Date | null;
  }>;
  orders: Array<{
    orderId: string;
    publicId: string;
    victim: SupportLatLng | null;
    inmate: SupportLatLng | null;
  }>;
}) {
  const orderByPublicId = new Map(
    input.orders.map((order) => [order.publicId, order]),
  );
  return input.officers.flatMap((officer) => {
    if (!officer.routeStartedAt || !officer.routeSuccessAt || !officer.routeOccurrencePublicId) {
      return [];
    }
    if (officer.routeTarget !== "victim" && officer.routeTarget !== "inmate") {
      return [];
    }
    if (
      !routeFollowIsLive({
        now: input.now,
        lastContactAt: officer.lastContactAt,
        recordedAt: officer.recordedAt,
      })
    ) {
      return [];
    }
    const order = orderByPublicId.get(officer.routeOccurrencePublicId);
    if (!order) return [];
    const destination = activeRouteDestination({
      target: officer.routeTarget,
      victim: order.victim,
      inmate: order.inmate,
    });
    if (!destination) return [];
    return [
      {
        officerId: officer.id,
        orderId: order.orderId,
        latitude: destination.latitude,
        longitude: destination.longitude,
      },
    ];
  });
}

export function supportMoved(
  previous: SupportLatLng | null,
  next: SupportLatLng,
) {
  if (!previous) return true;
  return (
    haversineDistanceMeters(
      previous.latitude,
      previous.longitude,
      next.latitude,
      next.longitude,
    ) >= MOVE_METERS
  );
}

/** O primeiro ponto depois que a rota nasce entra sempre. Os seguintes seguem o filtro de 1 m. */
export function shouldStoreOfficerPoint(input: {
  previous: (SupportLatLng & { recordedAt: Date }) | null;
  next: SupportLatLng;
  routeStartedAt: Date | null;
}) {
  if (
    input.routeStartedAt &&
    (!input.previous || input.previous.recordedAt < input.routeStartedAt)
  ) {
    return true;
  }
  return supportMoved(input.previous, input.next);
}

/** O relatório usa o intervalo pedido. Um alerta posterior não esconde o percurso anterior. */
export function reportSupportWindow(input: { from: Date; to: Date }) {
  return { from: input.from, to: input.to };
}

export function boardEpisodeStartedAt(input: {
  alertOpenedAt?: Date | null;
  routeStartedAts: Date[];
}) {
  if (input.alertOpenedAt) return input.alertOpenedAt;
  let earliest: Date | null = null;
  for (const started of input.routeStartedAts) {
    if (!earliest || started < earliest) earliest = started;
  }
  return earliest;
}

export function shouldAppendInmatePoint(input: {
  previous: (SupportLatLng & { recordedAt: Date }) | null;
  next: SupportLatLng;
  recordedAt: Date;
}) {
  if (
    input.previous &&
    input.recordedAt.getTime() < input.previous.recordedAt.getTime()
  ) {
    return false;
  }
  return supportMoved(input.previous, input.next);
}

export function pursuitAnchor(input: {
  latestPursuitInmate: (SupportLatLng & { recordedAt: string }) | null;
  violationInmate: (SupportLatLng & { recordedAt: string }) | null;
  lastInmate: (SupportLatLng & { recordedAt: string }) | null;
}) {
  return (
    input.latestPursuitInmate ?? input.violationInmate ?? input.lastInmate
  );
}

export type InmateFix = SupportLatLng & {
  recordedAt: string;
  /** Mock da medida. Não entra na escolha da posição real. */
  simulated?: boolean;
};

function inmateFixTime(fix: InmateFix | null | undefined) {
  if (!fix) return null;
  if (!Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) return null;
  const time = Date.parse(fix.recordedAt);
  if (!Number.isFinite(time)) return null;
  return time;
}

/**
 * Posição real mais recente entre a consulta da vítima e a do policial.
 * Os dois recordedAt são relógio do servidor, não o GPS da tornozeleira.
 * Empate fica na consulta da vítima.
 */
export function selectInmateFix(input: {
  fromVictim: InmateFix | null;
  fromOfficer: InmateFix | null;
  lastKnown?: InmateFix | null;
}) {
  const ranked = [
    { fix: input.fromVictim, tie: 0 },
    { fix: input.fromOfficer, tie: 1 },
  ].flatMap((candidate) => {
    if (!candidate.fix || candidate.fix.simulated) return [];
    const time = inmateFixTime(candidate.fix);
    if (time == null) return [];
    return [{ ...candidate, time }];
  });
  ranked.sort((a, b) => b.time - a.time || a.tie - b.tie);
  const chosen = ranked[0]?.fix;
  if (chosen) return chosen;
  const last = input.lastKnown;
  if (!last || last.simulated || inmateFixTime(last) == null) return null;
  return last;
}

export function trailsForBoard(input: {
  points: Array<{
    officerId: string;
    orderId: string;
    latitude: number;
    longitude: number;
    phase: SupportPhase;
    recordedAt: Date;
  }>;
  postViolationOrderIds: ReadonlySet<string>;
  episodeStartedAt: ReadonlyMap<string, Date>;
}) {
  const grouped = new Map<
    string,
    { officerId: string; orderId: string; points: SupportLatLng[] }
  >();
  for (const point of input.points) {
    const started = input.episodeStartedAt.get(point.orderId);
    if (started && point.recordedAt < started) continue;
    const after = input.postViolationOrderIds.has(point.orderId);
    if (after && point.phase !== "PURSUIT") continue;
    const key = `${point.officerId}:${point.orderId}`;
    const trail = grouped.get(key) ?? {
      officerId: point.officerId,
      orderId: point.orderId,
      points: [],
    };
    trail.points.push({
      latitude: point.latitude,
      longitude: point.longitude,
    });
    grouped.set(key, trail);
  }
  return [...grouped.values()].filter((trail) => trail.points.length > 0);
}

const orderSelect = {
  id: true,
  publicId: true,
  geofenceState: true,
  lookupStatus: true,
  isSimulation: true,
  simVictimLatitude: true,
  simVictimLongitude: true,
  lastInmateLatitude: true,
  lastInmateLongitude: true,
  lastInmateAt: true,
  victimLocations: {
    orderBy: { recordedAt: "desc" as const },
    take: 1,
    select: { latitude: true, longitude: true, accuracyMeters: true },
  },
  inmate: {
    select: {
      externalInmateId: true,
      simulatedLocation: { select: { latitude: true, longitude: true } },
    },
  },
} satisfies Prisma.ProtectionOrderSelect;

type SupportOrder = Prisma.ProtectionOrderGetPayload<{ select: typeof orderSelect }>;

function victimPoint(order: SupportOrder): SupportLatLng | null {
  if (
    order.isSimulation &&
    order.simVictimLatitude != null &&
    order.simVictimLongitude != null
  ) {
    return {
      latitude: order.simVictimLatitude,
      longitude: order.simVictimLongitude,
    };
  }
  const stored = order.victimLocations[0];
  if (!stored) return null;
  return { latitude: stored.latitude, longitude: stored.longitude };
}

function aggressorPoint(order: SupportOrder): SupportLatLng | null {
  if (order.lastInmateLatitude != null && order.lastInmateLongitude != null) {
    return {
      latitude: order.lastInmateLatitude,
      longitude: order.lastInmateLongitude,
    };
  }
  const simulated = order.inmate.simulatedLocation;
  if (order.isSimulation && simulated) {
    return { latitude: simulated.latitude, longitude: simulated.longitude };
  }
  return null;
}

function seesOrder(
  officer: {
    latitude: number;
    longitude: number;
    accuracyMeters: number;
    radiusMeters: number;
    statewide: boolean;
  },
  order: SupportOrder,
) {
  if (!violationBlocksClosure(order.geofenceState)) return false;
  const victim = victimPoint(order);
  const aggressor =
    order.lookupStatus === "OK" ? aggressorPoint(order) : null;
  const inside = (point: SupportLatLng | null) =>
    point != null &&
    officerCoversPoint({
      statewide: officer.statewide,
      officerLatitude: officer.latitude,
      officerLongitude: officer.longitude,
      officerAccuracyMeters: officer.accuracyMeters,
      radiusMeters: officer.radiusMeters,
      point,
    });
  return inside(victim) || inside(aggressor);
}

async function appendOfficerPoint(
  db: SupportDb,
  input: {
    fieldOfficerId: string;
    protectionOrderId: string;
    latitude: number;
    longitude: number;
    recordedAt: Date;
    phase: SupportPhase;
    routeStartedAt: Date | null;
  },
) {
  const previous = await db.fieldOfficerTrackPoint.findFirst({
    where: {
      fieldOfficerId: input.fieldOfficerId,
      protectionOrderId: input.protectionOrderId,
    },
    orderBy: { recordedAt: "desc" },
    select: { latitude: true, longitude: true, recordedAt: true },
  });
  if (
    !shouldStoreOfficerPoint({
      previous,
      next: { latitude: input.latitude, longitude: input.longitude },
      routeStartedAt: input.routeStartedAt,
    })
  ) {
    return;
  }
  await db.fieldOfficerTrackPoint.create({
    data: {
      fieldOfficerId: input.fieldOfficerId,
      protectionOrderId: input.protectionOrderId,
      latitude: input.latitude,
      longitude: input.longitude,
      recordedAt: input.recordedAt,
      phase: input.phase,
    },
  });
}

async function appendInmatePoint(
  db: PrismaClient,
  input: {
    protectionOrderId: string;
    latitude: number;
    longitude: number;
  },
) {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${input.protectionOrderId}, 0))
    `;
    const rows = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT now() AS now
    `;
    const recordedAt = new Date(rows[0]?.now ?? Date.now());
    const previous = await tx.pursuitInmatePoint.findFirst({
      where: { protectionOrderId: input.protectionOrderId },
      orderBy: { recordedAt: "desc" },
      select: { latitude: true, longitude: true, recordedAt: true },
    });
    if (
      !shouldAppendInmatePoint({
        previous,
        next: input,
        recordedAt,
      })
    ) {
      return;
    }
    await tx.pursuitInmatePoint.create({
      data: {
        protectionOrderId: input.protectionOrderId,
        latitude: input.latitude,
        longitude: input.longitude,
        recordedAt,
      },
    });
  });
}

/** Rota ativa vira um percurso só. Quem apenas entrou no raio continua na outra fase. */
export function officerTrackPhase(input: { routeHere: boolean; nearby: boolean }) {
  if (input.routeHere) return "PURSUIT" as const;
  if (input.nearby) return "NEARBY" as const;
  return null;
}

export { shouldLookupInmateFromOfficer } from "@/services/inmate-fix";

async function supportClock(db: PrismaClient) {
  const rows = await db.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}

async function latestPursuitFixes(db: PrismaClient, orderIds: string[]) {
  const fixes = new Map<string, InmateSourceFix>();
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

export async function recordFieldSupport(
  officerId: string,
  db: PrismaClient = prisma,
) {
  const officer = await db.fieldOfficer.findFirst({
    where: { id: officerId, removedAt: null },
    select: {
      latitude: true,
      longitude: true,
      accuracyMeters: true,
      radiusMeters: true,
      statewide: true,
      recordedAt: true,
      gpsOffAt: true,
      routeTarget: true,
      routeOccurrencePublicId: true,
      routeSuccessAt: true,
      routeStartedAt: true,
    },
  });
  if (
    !officer ||
    officer.gpsOffAt ||
    officer.latitude == null ||
    officer.longitude == null ||
    officer.recordedAt == null ||
    officer.accuracyMeters == null
  ) {
    return;
  }

  const routePublicId =
    officer.routeStartedAt != null &&
    officer.routeSuccessAt != null &&
    officer.routeOccurrencePublicId &&
    (officer.routeTarget === "inmate" || officer.routeTarget === "victim")
      ? officer.routeOccurrencePublicId
      : null;
  const orders = await db.protectionOrder.findMany({
    where: {
      status: "ACTIVE",
      OR: [
        { geofenceState: { in: ["VIOLATING", "PENDING_SAFE"] } },
        ...(routePublicId ? [{ publicId: routePublicId }] : []),
      ],
    },
    select: orderSelect,
  });
  const now = await supportClock(db);
  const inmateRouteIds = orders.flatMap((order) =>
    routePublicId === order.publicId && officer.routeTarget === "inmate" ? [order.id] : [],
  );
  const pursuitFixes = await latestPursuitFixes(db, inmateRouteIds);

  for (const order of orders) {
    const routeHere = routePublicId === order.publicId;
    const nearby =
      !routeHere &&
      seesOrder(
        {
          latitude: officer.latitude,
          longitude: officer.longitude,
          accuracyMeters: officer.accuracyMeters,
          radiusMeters: officer.radiusMeters,
          statewide: officer.statewide,
        },
        order,
      );
    const phase = officerTrackPhase({ routeHere, nearby });
    if (!phase) continue;
    await appendOfficerPoint(db, {
      fieldOfficerId: officerId,
      protectionOrderId: order.id,
      latitude: officer.latitude,
      longitude: officer.longitude,
      recordedAt: officer.recordedAt,
      phase,
      routeStartedAt: routeHere ? officer.routeStartedAt : null,
    });
    const targetsInmate = officer.routeTarget === "inmate";
    const officerFix =
      routeHere && targetsInmate ? (pursuitFixes.get(order.id) ?? null) : null;
    if (
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: routeHere,
        targetsInmate,
        now,
        victim: victimInmateCandidate({
          lookupStatus: order.lookupStatus,
          latitude: order.lastInmateLatitude,
          longitude: order.lastInmateLongitude,
          recordedAt: order.lastInmateAt,
        }),
        officer: officerFix,
      })
    ) {
      const inmate = await lookupInmateFromOfficer(order, {
        latitude: officer.latitude,
        longitude: officer.longitude,
      });
      if (inmate) {
        await appendInmatePoint(db, {
          protectionOrderId: order.id,
          latitude: inmate.latitude,
          longitude: inmate.longitude,
        });
      }
    }
  }
}

async function lookupInmateFromOfficer(
  order: SupportOrder,
  officer: SupportLatLng,
) {
  const idDetento = order.inmate.externalInmateId?.trim();
  if (!idDetento) return null;
  try {
    const found = await localizarDetento({
      idDetento,
      latitude: officer.latitude,
      longitude: officer.longitude,
      isSimulation: order.isSimulation,
    });
    return {
      latitude: found.latitudePreso,
      longitude: found.longitudePreso,
    };
  } catch (error) {
    if (
      error instanceof InmateOutOfWindowError ||
      error instanceof AnkleMonitorApiError ||
      error instanceof AnkleMonitorTimeoutError
    ) {
      return null;
    }
    throw error;
  }
}

export async function listPostViolationPursuits(db: SupportDb = prisma) {
  const officers = await db.fieldOfficer.findMany({
    where: {
      removedAt: null,
      routeTarget: { in: ["victim", "inmate"] },
      routeStartedAt: { not: null },
      routeOccurrencePublicId: { not: null },
    },
    select: { id: true, routeTarget: true, routeOccurrencePublicId: true },
  });
  const officerIdsByPublicId = new Map<string, string[]>();
  const inmateRouteByPublicId = new Map<string, boolean>();
  for (const officer of officers) {
    const publicId = officer.routeOccurrencePublicId;
    if (!publicId) continue;
    const ids = officerIdsByPublicId.get(publicId) ?? [];
    ids.push(officer.id);
    officerIdsByPublicId.set(publicId, ids);
    if (officer.routeTarget === "inmate") inmateRouteByPublicId.set(publicId, true);
  }
  const publicIds = [...officerIdsByPublicId.keys()];
  if (publicIds.length === 0) return [];

  const orders = await db.protectionOrder.findMany({
    where: {
      publicId: { in: publicIds },
      status: "ACTIVE",
      geofenceState: { notIn: ["VIOLATING", "PENDING_SAFE"] },
    },
    select: {
      id: true,
      publicId: true,
      lastInmateLatitude: true,
      lastInmateLongitude: true,
      lastInmateAt: true,
      updatedAt: true,
      isSimulation: true,
    },
  });
  if (orders.length === 0) return [];
  const orderIds = orders.map((order) => order.id);
  const [violations, firstInmates] = await Promise.all([
    db.trackingPoint.findMany({
      where: { protectionOrderId: { in: orderIds }, zone: "VIOLATION" },
      orderBy: { recordedAt: "desc" },
      distinct: ["protectionOrderId"],
      select: {
        protectionOrderId: true,
        inmateLatitude: true,
        inmateLongitude: true,
        recordedAt: true,
      },
    }),
    db.pursuitInmatePoint.findMany({
      where: { protectionOrderId: { in: orderIds } },
      orderBy: { recordedAt: "desc" },
      distinct: ["protectionOrderId"],
      select: {
        protectionOrderId: true,
        latitude: true,
        longitude: true,
        recordedAt: true,
      },
    }),
  ]);
  const violationByOrder = new Map(
    violations.map((point) => [point.protectionOrderId, point]),
  );
  const firstByOrder = new Map(
    firstInmates.map((point) => [point.protectionOrderId, point]),
  );

  return orders.flatMap((order) => {
    const violation = violationByOrder.get(order.id);
    const first = firstByOrder.get(order.id);
    const latestPursuitInmate = first
      ? {
          latitude: first.latitude,
          longitude: first.longitude,
          recordedAt: first.recordedAt.toISOString(),
          simulated: order.isSimulation,
        }
      : null;
    const violationInmate = violation
      ? {
          latitude: violation.inmateLatitude,
          longitude: violation.inmateLongitude,
          recordedAt: violation.recordedAt.toISOString(),
          simulated: order.isSimulation,
        }
      : null;
    const lastInmate =
      order.lastInmateLatitude != null && order.lastInmateLongitude != null
        ? {
            latitude: order.lastInmateLatitude,
            longitude: order.lastInmateLongitude,
            recordedAt: (order.lastInmateAt ?? order.updatedAt).toISOString(),
            simulated: order.isSimulation,
          }
        : null;
    const anchor = pursuitAnchor({
      latestPursuitInmate,
      violationInmate,
      lastInmate,
    });
    if (!anchor) return [];
    return [{
      orderId: order.id,
      anchor,
      marker: selectInmateFix({
        fromVictim: lastInmate,
        fromOfficer: latestPursuitInmate,
        lastKnown: violationInmate,
      }),
      officerIds: officerIdsByPublicId.get(order.publicId) ?? [],
      inmateRoute: inmateRouteByPublicId.get(order.publicId) === true,
    }];
  });
}

export async function listBoardTrails(
  orderIds: string[],
  postViolationOrderIds: ReadonlySet<string>,
  db: SupportDb = prisma,
) {
  if (orderIds.length === 0) return [];
  const [points, alerts] = await Promise.all([
    db.fieldOfficerTrackPoint.findMany({
      where: { protectionOrderId: { in: orderIds } },
      orderBy: { recordedAt: "asc" },
      select: {
        fieldOfficerId: true,
        protectionOrderId: true,
        latitude: true,
        longitude: true,
        phase: true,
        recordedAt: true,
      },
    }),
    db.alert.findMany({
      where: { protectionOrderId: { in: orderIds } },
      orderBy: { openedAt: "desc" },
      distinct: ["protectionOrderId"],
      select: { protectionOrderId: true, openedAt: true },
    }),
  ]);
  const episodeStartedAt = new Map(
    alerts.map((alert) => [alert.protectionOrderId, alert.openedAt]),
  );
  const orders = await db.protectionOrder.findMany({
    where: { id: { in: orderIds } },
    select: { id: true, publicId: true },
  });
  const missing = orders.filter((order) => !episodeStartedAt.has(order.id));
  if (missing.length > 0) {
    const pursuers = await db.fieldOfficer.findMany({
      where: {
        removedAt: null,
        routeTarget: "inmate",
        routeStartedAt: { not: null },
        routeOccurrencePublicId: { in: missing.map((order) => order.publicId) },
      },
      select: { routeOccurrencePublicId: true, routeStartedAt: true },
    });
    const startedByPublicId = new Map<string, Date[]>();
    for (const pursuer of pursuers) {
      if (!pursuer.routeOccurrencePublicId || !pursuer.routeStartedAt) continue;
      const current = startedByPublicId.get(pursuer.routeOccurrencePublicId) ?? [];
      current.push(pursuer.routeStartedAt);
      startedByPublicId.set(pursuer.routeOccurrencePublicId, current);
    }
    for (const order of missing) {
      const started = boardEpisodeStartedAt({
        routeStartedAts: startedByPublicId.get(order.publicId) ?? [],
      });
      if (started) episodeStartedAt.set(order.id, started);
    }
  }
  return trailsForBoard({
    points: points.map((point) => ({
      officerId: point.fieldOfficerId,
      orderId: point.protectionOrderId,
      latitude: point.latitude,
      longitude: point.longitude,
      phase: point.phase,
      recordedAt: point.recordedAt,
    })),
    postViolationOrderIds,
    episodeStartedAt,
  });
}

export async function listReportSupport(
  orderId: string,
  from: Date,
  to: Date,
  db: SupportDb = prisma,
) {
  const window = reportSupportWindow({ from, to });
  const [officers, inmate, order] = await Promise.all([
    db.fieldOfficerTrackPoint.findMany({
      where: {
        protectionOrderId: orderId,
        recordedAt: { gte: window.from, lte: window.to },
      },
      orderBy: { recordedAt: "asc" },
      select: {
        fieldOfficerId: true,
        latitude: true,
        longitude: true,
        recordedAt: true,
        fieldOfficer: { select: { fullName: true } },
      },
    }),
    db.pursuitInmatePoint.findMany({
      where: {
        protectionOrderId: orderId,
        recordedAt: { gte: window.from, lte: window.to },
      },
      orderBy: { recordedAt: "asc" },
      select: { latitude: true, longitude: true, recordedAt: true },
    }),
    db.protectionOrder.findUnique({
      where: { id: orderId },
      select: { publicId: true },
    }),
  ]);
  const grouped = new Map<
    string,
    {
      id: string;
      name: string;
      points: Array<SupportLatLng & { recordedAt: string }>;
    }
  >();
  for (const point of officers) {
    const trail = grouped.get(point.fieldOfficerId) ?? {
      id: point.fieldOfficerId,
      name: point.fieldOfficer.fullName,
      points: [],
    };
    trail.points.push({
      latitude: point.latitude,
      longitude: point.longitude,
      recordedAt: point.recordedAt.toISOString(),
    });
    grouped.set(point.fieldOfficerId, trail);
  }
  const officerIds = [...grouped.keys()];
  const events =
    order && officerIds.length > 0
      ? await db.auditLog.findMany({
          where: {
            action: "FIELD_OFFICER_ROUTE",
            entityType: "field_officer",
            entityId: { in: officerIds },
            createdAt: { lte: window.to },
          },
          orderBy: { createdAt: "asc" },
          select: { entityId: true, createdAt: true, metadata: true },
        })
      : [];
  return {
    officers: [...grouped.values()],
    inmate: inmate.map((point) => ({
      latitude: point.latitude,
      longitude: point.longitude,
      recordedAt: point.recordedAt.toISOString(),
    })),
    routes: reportRouteLinks({
      occurrencePublicId: order?.publicId ?? "",
      events: events.flatMap((event) =>
        event.entityId
          ? [{ officerId: event.entityId, createdAt: event.createdAt, metadata: event.metadata }]
          : [],
      ),
    }),
  };
}

export async function deleteReportSupport(
  orderId: string,
  from: Date,
  to: Date,
  db: SupportDb = prisma,
) {
  await db.fieldOfficerTrackPoint.deleteMany({
    where: {
      protectionOrderId: orderId,
      recordedAt: { gte: from, lte: to },
    },
  });
  await db.pursuitInmatePoint.deleteMany({
    where: {
      protectionOrderId: orderId,
      recordedAt: { gte: from, lte: to },
    },
  });
}
