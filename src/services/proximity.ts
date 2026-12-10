import { databaseNow } from "@/lib/database-clock";
import { haversineDistanceMeters } from "@/lib/geo";
import { prisma } from "@/lib/prisma";
import type { GeofenceState } from "@/generated/prisma/client";
import {
  AnkleMonitorApiError,
  AnkleMonitorTimeoutError,
  InmateOutOfWindowError,
  localizarDetento,
} from "@/integrations/ankle-monitor";
import { AppError, NotFoundError } from "@/lib/errors";
import {
  findActiveDeviceSignal,
  type ActiveDeviceWithOrder,
} from "@/repositories/device.repository";
import { findOpenAlertByOrderId } from "@/repositories/alert.repository";
import { findProtectionOrderById } from "@/repositories/protection-order.repository";
import { notifyVictimOfViolation } from "@/services/notify-victim";
import { ensureProtectionOrderNotExpired } from "@/services/protection-order-expiry";
import {
  alertBlockMessage,
  alertBlockReason,
  clockSampleFromEcho,
  expectedIntervalSeconds,
  intervalAfterFailure,
  MAX_TRUSTED_OFFSET_UNCERTAINTY_MS,
  victimFixProblem,
  zoneFromLookup,
  type ClockSample,
  type FixAgeBasis,
  type LocationGapReason,
  type VictimFixProblem,
} from "@/services/proximity-policy";
import {
  commitLockedProximity,
  type ProximityCommitResult,
} from "@/services/proximity-commit";
import { recordTrackingPoint } from "@/services/tracking";
import { writeAuditLog } from "@/services/write-audit-log";

type AuditMeta = {
  ip?: string | null;
  userAgent?: string | null;
};

type ProximityCoords = {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  recordedAt?: Date;
  deviceTime?: Date;
  fixAgeMs?: number;
  fixAgeUncertaintyMs?: number;
  fixAgeBasis?: FixAgeBasis;
  echoServerTime?: Date;
  echoDeviceTime?: Date;
  rttMs?: number;
  appState?: "foreground" | "background";
};

export type ProximityCheckResponse = {
  geofenceState: GeofenceState;
  alert: {
    publicId: string;
    status: string;
    openedAt: string;
    distanceMeters: number;
  } | null;
  inmateLocation: {
    latitude: number;
    longitude: number;
    timestamp: string;
  } | null;
  distanceMeters: number | null;
  radiusMeters: number;
  judicialRef: string | null;
  startsAt: string | null;
  endsAt: string | null;
  nextCheckSuggestedSeconds: number;
  serverTime: string;
  degraded: boolean;
  /** Nome cadastrado do preso (Presos). */
  inmateName: string | null;
  /** Por que o check ficou degradado; ausente quando degradado=false. */
  degradedReason?: string;
  /** Com degradedReason "stale_victim_fix": precisão ruim ou horário fora da janela. */
  fixProblem?: VictimFixProblem;
  locationGap?: LocationGapReason;
  lookupStatus: "UNKNOWN" | "OK" | "OUT_OF_WINDOW" | "FAILED";
};

const ALERT_REFRESH_AUDIT_THROTTLE_MS = 60_000;

type OrderForProximity = NonNullable<
  Awaited<ReturnType<typeof findProtectionOrderById>>
>;

function toAlertSummary(
  alert: {
    publicId: string;
    status: string;
    openedAt: Date;
    lastDistanceM: number;
  } | null,
) {
  if (!alert) return null;
  return {
    publicId: alert.publicId,
    status: alert.status,
    openedAt: alert.openedAt.toISOString(),
    distanceMeters: alert.lastDistanceM,
  };
}

function inmateFromAlert(
  alert: {
    inmateLatitude: number | null;
    inmateLongitude: number | null;
    externalTimestamp: Date | null;
    updatedAt: Date;
  } | null,
): ProximityCheckResponse["inmateLocation"] {
  if (
    !alert ||
    alert.inmateLatitude == null ||
    alert.inmateLongitude == null
  ) {
    return null;
  }

  return {
    latitude: alert.inmateLatitude,
    longitude: alert.inmateLongitude,
    timestamp: (alert.externalTimestamp ?? alert.updatedAt).toISOString(),
  };
}

function buildResponse(params: {
  geofenceState: GeofenceState;
  alert: Parameters<typeof toAlertSummary>[0];
  inmateLocation: ProximityCheckResponse["inmateLocation"];
  distanceMeters: number | null;
  radiusMeters: number;
  judicialRef: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  inmateName: string | null;
  degraded: boolean;
  degradedReason?: string;
  fixProblem?: VictimFixProblem;
  locationGap?: LocationGapReason;
  nextCheckSuggestedSeconds: number;
  lookupStatus: ProximityCheckResponse["lookupStatus"];
  now: Date;
}): ProximityCheckResponse {
  const insideRadius =
    params.distanceMeters != null &&
    params.distanceMeters <= params.radiusMeters;

  const response: ProximityCheckResponse = {
    geofenceState: params.geofenceState,
    alert: toAlertSummary(params.alert),
    inmateLocation: insideRadius ? params.inmateLocation : null,
    distanceMeters: params.distanceMeters,
    radiusMeters: params.radiusMeters,
    judicialRef: params.judicialRef,
    startsAt: params.startsAt?.toISOString() ?? null,
    endsAt: params.endsAt?.toISOString() ?? null,
    nextCheckSuggestedSeconds: params.nextCheckSuggestedSeconds,
    serverTime: params.now.toISOString(),
    degraded: params.degraded,
    inmateName: params.inmateName,
    lookupStatus: params.lookupStatus,
  };

  if (params.degraded && params.degradedReason) {
    response.degradedReason = params.degradedReason;
  }
  if (params.degraded && params.fixProblem) {
    response.fixProblem = params.fixProblem;
  }
  if (params.degraded && params.locationGap) {
    response.locationGap = params.locationGap;
  }

  return response;
}

function isExternalApiError(error: unknown) {
  return (
    error instanceof AnkleMonitorApiError ||
    error instanceof AnkleMonitorTimeoutError
  );
}

async function runProximityEngine(params: {
  order: OrderForProximity;
  coords: ProximityCoords;
  actor:
    | { type: "DEVICE"; deviceId: string }
    | { type: "USER"; userId: string };
  meta?: AuditMeta;
  source?: string;
}): Promise<ProximityCheckResponse> {
  const { order, coords, actor, meta } = params;

  if (order.status !== "ACTIVE") {
    throw new AppError(
      "ORDER_NOT_ACTIVE",
      "Somente medidas ativas podem verificar proximidade",
      400,
    );
  }

  const checkedAt = await databaseNow();
  const recordedAt = coords.recordedAt ?? checkedAt;
  const previousClock = previousClockOf(order);
  const nextClock = clockSampleFromEcho({
    echoServerTime: coords.echoServerTime,
    echoDeviceTime: coords.echoDeviceTime,
    rttMs: coords.rttMs,
    observedAt: checkedAt,
  });
  const timing = {
    orderId: order.id,
    checkedAt,
    recordedAt,
    latitude: coords.latitude,
    longitude: coords.longitude,
    accuracyMeters: coords.accuracyMeters,
    deviceTime: coords.deviceTime,
    fixAgeMs: coords.fixAgeMs,
    fixAgeUncertaintyMs: coords.fixAgeUncertaintyMs,
    fixAgeBasis: coords.fixAgeBasis,
    previousClock,
    nextClock,
    isSimulation: order.isSimulation,
    source: params.source,
  };

  const fixProblem = victimFixProblem({
    accuracyMeters: coords.accuracyMeters,
    recordedAt: coords.recordedAt,
    now: checkedAt,
  });

  if (fixProblem) {
    const committed = await commitLockedProximity({
      ...timing,
      lookup: { kind: "prechecked" },
    });
    console.log("[proximity/check] coordenada recusada", {
      orderId: order.id,
      reason: fixProblem,
      action: committed.action,
      accuracyMeters: coords.accuracyMeters ?? null,
      recordedAt: coords.recordedAt?.toISOString() ?? null,
    });
    return responseFromCommit(order, committed, checkedAt);
  }

  if (order.inmate?.externalInmateId == null) {
    console.log("[proximity/check] degradado: preso sem ID de tornozeleira");
    const openAlert = await findOpenAlertByOrderId(order.id);
    return buildResponse({
      geofenceState: order.geofenceState,
      alert: openAlert,
      inmateLocation: inmateFromAlert(openAlert),
      distanceMeters: null,
      radiusMeters: order.radiusMeters,
      judicialRef: order.judicialRef ?? null,
      startsAt: order.startsAt ?? null,
      endsAt: order.endsAt ?? null,
      inmateName: order.inmate?.fullName?.trim() || null,
      degraded: true,
      degradedReason: "missing_external_inmate_id",
      nextCheckSuggestedSeconds: intervalAfterFailure(),
      now: checkedAt,
      lookupStatus: "FAILED",
    });
  }

  let localizar: Awaited<ReturnType<typeof localizarDetento>>;
  try {
    localizar = await localizarDetento({
      idDetento: order.inmate.externalInmateId,
      latitude: coords.latitude,
      longitude: coords.longitude,
      isSimulation: order.isSimulation,
    });
  } catch (error) {
    if (error instanceof InmateOutOfWindowError) {
      const committed = await commitLockedProximity({
        ...timing,
        lookup: { kind: "out_of_window" },
      });
      return responseFromCommit(order, committed, checkedAt);
    }

    if (isExternalApiError(error)) {
      await writeAuditLog({
        actorUserId: actor.type === "USER" ? actor.userId : null,
        actorType: actor.type === "DEVICE" ? "DEVICE" : "USER",
        action: "EXTERNAL_API_ERROR",
        entityType: "ProtectionOrder",
        entityId: order.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          operation: "proximity_check",
          deviceId: actor.type === "DEVICE" ? actor.deviceId : undefined,
          message: error instanceof Error ? error.message : String(error),
        },
      });
      const committed = await commitLockedProximity({
        ...timing,
        lookup: { kind: "failed" },
      });
      return responseFromCommit(
        order,
        committed,
        checkedAt,
        "external_location_unavailable",
      );
    }
    throw error;
  }

  const externalTimestamp = (() => {
    const parsed = new Date(localizar.timestamp);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  })();
  const committed = await commitLockedProximity({
    ...timing,
    lookup: {
      kind: "ok",
      distanceMeters: localizar.distanciaMetros,
      inmateLatitude: localizar.latitudePreso,
      inmateLongitude: localizar.longitudePreso,
      externalTimestamp,
    },
  });
  await afterCommit({
    order,
    actor,
    meta,
    committed,
    checkedAt,
    coords,
  });
  return responseFromCommit(order, committed, checkedAt);
}

function previousClockOf(order: OrderForProximity): ClockSample | null {
  if (order.deviceClockOffsetMs == null || !order.deviceClockObservedAt) {
    return null;
  }
  return {
    offsetMs: order.deviceClockOffsetMs,
    uncertaintyMs: MAX_TRUSTED_OFFSET_UNCERTAINTY_MS,
    observedAt: order.deviceClockObservedAt,
  };
}

function responseFromCommit(
  order: OrderForProximity,
  committed: ProximityCommitResult,
  checkedAt: Date,
  degradedReason?: string,
): ProximityCheckResponse {
  const degraded =
    committed.action === "superseded"
      ? false
      : committed.action === "contact" ||
        committed.action === "lookup_failed" ||
        Boolean(degradedReason);
  const inmateFromFix = committed.applied
    ? {
        latitude: committed.applied.inmateLatitude,
        longitude: committed.applied.inmateLongitude,
        timestamp: (
          committed.applied.externalTimestamp ?? checkedAt
        ).toISOString(),
      }
    : inmateFromAlert(committed.alert);
  const gap =
    committed.locationGap === "NONE" ? undefined : committed.locationGap;

  return buildResponse({
    geofenceState: committed.geofenceState,
    alert: committed.alert,
    inmateLocation: inmateFromFix,
    distanceMeters:
      committed.action === "contact" || committed.action === "lookup_failed"
        ? null
        : committed.lastDistanceM,
    radiusMeters: order.radiusMeters,
    judicialRef: order.judicialRef ?? null,
    startsAt: order.startsAt ?? null,
    endsAt: order.endsAt ?? null,
    inmateName: order.inmate?.fullName?.trim() || null,
    degraded,
    degradedReason:
      degradedReason ??
      (committed.action === "contact" ? "stale_victim_fix" : undefined),
    fixProblem: committed.problem ?? undefined,
    locationGap: degraded ? gap : undefined,
    nextCheckSuggestedSeconds: committed.nextCheckSuggestedSeconds,
    now: checkedAt,
    lookupStatus: committed.lookupStatus,
  });
}

async function afterCommit(input: {
  order: OrderForProximity;
  actor:
    | { type: "DEVICE"; deviceId: string }
    | { type: "USER"; userId: string };
  meta?: AuditMeta;
  committed: ProximityCommitResult;
  checkedAt: Date;
  coords: ProximityCoords;
}) {
  const applied = input.committed.applied;
  if (input.committed.action !== "applied" || !applied) return;
  const { order, actor, meta, committed, checkedAt, coords } = input;
  const evaluation = applied.evaluation;

  if (committed.alertEvent?.type === "opened") {
    await writeAuditLog({
      actorUserId: actor.type === "USER" ? actor.userId : null,
      actorType: actor.type === "DEVICE" ? "DEVICE" : "USER",
      action: "ALERT_OPENED",
      entityType: "Alert",
      entityId: committed.alertEvent.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        protectionOrderId: order.id,
        distanceMeters: applied.distanceMeters,
        geofenceState: evaluation.nextState,
        deviceId: actor.type === "DEVICE" ? actor.deviceId : undefined,
      },
    });
  }

  if (committed.alertEvent?.type === "refreshed") {
    const previousUpdatedAt = committed.alertEvent.previousUpdatedAt;
    if (
      checkedAt.getTime() - previousUpdatedAt.getTime() >=
      ALERT_REFRESH_AUDIT_THROTTLE_MS
    ) {
      await writeAuditLog({
        actorUserId: actor.type === "USER" ? actor.userId : null,
        actorType: actor.type === "DEVICE" ? "DEVICE" : "USER",
        action: "ALERT_REFRESHED",
        entityType: "Alert",
        entityId: committed.alertEvent.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          protectionOrderId: order.id,
          distanceMeters: applied.distanceMeters,
          deviceId: actor.type === "DEVICE" ? actor.deviceId : undefined,
        },
      });
    }
  }

  if (committed.alertEvent?.type === "resolved") {
    await writeAuditLog({
      actorUserId: actor.type === "USER" ? actor.userId : null,
      actorType: actor.type === "DEVICE" ? "DEVICE" : "USER",
      action: "ALERT_RESOLVED",
      entityType: "Alert",
      entityId: committed.alertEvent.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        protectionOrderId: order.id,
        distanceMeters: applied.distanceMeters,
        reason: "geofence_exit",
        deviceId: actor.type === "DEVICE" ? actor.deviceId : undefined,
      },
    });
  }

  const shouldNotifyVictim =
    evaluation.nextState === "VIOLATING" &&
    (evaluation.shouldOpenAlert ||
      applied.previousState !== "VIOLATING" ||
      actor.type === "USER");
  if (shouldNotifyVictim) {
    try {
      await notifyVictimOfViolation({
        protectionOrderId: order.id,
        distanceMeters: applied.distanceMeters,
      });
    } catch (error) {
      console.error("[push] falha ao notificar vítima", error);
    }
  }

  await ensureProtectionOrderNotExpired({
    id: order.id,
    publicId: order.publicId,
    status: order.status,
    endsAt: order.endsAt,
    geofenceState: evaluation.nextState,
  });

  try {
    await recordTrackingPoint({
      protectionOrderId: order.id,
      recordedAt: checkedAt,
      distanceMeters: applied.distanceMeters,
      radiusMeters: order.radiusMeters,
      watchRadiusMeters: order.watchRadiusMeters,
      geofenceViolating: evaluation.nextState === "VIOLATING",
      previousDistanceMeters: applied.previousDistanceMeters,
      victimLatitude: coords.latitude,
      victimLongitude: coords.longitude,
      inmateLatitude: applied.inmateLatitude,
      inmateLongitude: applied.inmateLongitude,
    });
  } catch (error) {
    console.error("[tracking] falha ao gravar percurso", error);
  }

  if (evaluation.auditProximity) {
    await writeAuditLog({
      actorUserId: actor.type === "USER" ? actor.userId : null,
      actorType: actor.type === "DEVICE" ? "DEVICE" : "USER",
      action: "PROXIMITY_CHECKED",
      entityType: "ProtectionOrder",
      entityId: order.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        distanceMeters: applied.distanceMeters,
        geofenceState: evaluation.nextState,
        previousState: applied.previousState,
        pendingCount: evaluation.pendingCount,
        deviceId: actor.type === "DEVICE" ? actor.deviceId : undefined,
      },
    });
  }
}


export async function checkProximityService(params: {
  device: ActiveDeviceWithOrder;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  recordedAt?: Date;
  deviceTime?: Date;
  fixAgeMs?: number;
  fixAgeUncertaintyMs?: number;
  fixAgeBasis?: FixAgeBasis;
  echoServerTime?: Date;
  echoDeviceTime?: Date;
  rttMs?: number;
  appState?: "foreground" | "background";
  meta?: AuditMeta;
}): Promise<ProximityCheckResponse> {
  const order = await findProtectionOrderById(params.device.protectionOrderId);
  if (!order) {
    throw new NotFoundError("Medida protetiva não encontrada");
  }

  return runProximityEngine({
    order,
    coords: {
      latitude: params.latitude,
      longitude: params.longitude,
      accuracyMeters: params.accuracyMeters,
      recordedAt: params.recordedAt,
      deviceTime: params.deviceTime,
      fixAgeMs: params.fixAgeMs,
      fixAgeUncertaintyMs: params.fixAgeUncertaintyMs,
      fixAgeBasis: params.fixAgeBasis,
      echoServerTime: params.echoServerTime,
      echoDeviceTime: params.echoDeviceTime,
      rttMs: params.rttMs,
      appState: params.appState,
    },
    actor: { type: "DEVICE", deviceId: params.device.id },
    meta: params.meta,
    source: "APP",
  });
}

/**
 * Mesmo motor de proximidade, autenticado como polícia (teste no painel).
 */
export async function liveFixBlockForOrder(order: {
  id: string;
  lastContactAt: Date | null;
  lastGpsAt: Date | null;
  gpsOffAt: Date | null;
  lookupStatus: ProximityCheckResponse["lookupStatus"];
  geofenceState: GeofenceState;
  lastDistanceM: number | null;
  radiusMeters: number;
  watchRadiusMeters: number;
}) {
  const device = await findActiveDeviceSignal(order.id);
  const zone = zoneFromLookup({
    lookupStatus: order.lookupStatus,
    geofenceState: order.geofenceState,
    distanceMeters: order.lastDistanceM,
    radiusMeters: order.radiusMeters,
    watchRadiusMeters: order.watchRadiusMeters,
  });

  return alertBlockReason({
    hasActiveDevice: Boolean(device),
    now: await databaseNow(),
    lastContactAt: order.lastContactAt ?? device?.lastSeenAt ?? null,
    lastGpsAt: order.lastGpsAt,
    gpsOffAt: order.gpsOffAt,
    expectedSeconds: expectedIntervalSeconds(zone),
  });
}

export async function checkProximityForOrderAsPolice(
  orderId: string,
  coords: ProximityCoords,
  actorUserId: string,
  meta?: AuditMeta,
): Promise<ProximityCheckResponse> {
  const order = await findProtectionOrderById(orderId);
  if (!order) {
    throw new NotFoundError("Medida protetiva não encontrada");
  }

  const block = await liveFixBlockForOrder(order);
  if (block) {
    throw new AppError("APP_NOT_READY", alertBlockMessage(block), 409);
  }

  return runProximityEngine({
    order,
    coords,
    actor: { type: "USER", userId: actorUserId },
    meta,
    source: "POLICE_TEST",
  });
}

/** O celular do preso compara a posição dele com a última da vítima e pode abrir a violação. */
export async function checkProximityFromInmatePhone(input: {
  orderId: string;
  inmateDeviceId: string;
  latitude: number;
  longitude: number;
  recordedAt: Date;
}) {
  const order = await findProtectionOrderById(input.orderId);
  if (!order || order.status !== "ACTIVE" || order.isSimulation) return null;

  const victim = await prisma.victimLocation.findFirst({
    where: { protectionOrderId: order.id },
    orderBy: { recordedAt: "desc" },
    select: {
      latitude: true,
      longitude: true,
      recordedAt: true,
      accuracyMeters: true,
    },
  });
  if (!victim) return null;

  const checkedAt = await databaseNow();
  if (
    victimFixProblem({
      accuracyMeters: victim.accuracyMeters,
      recordedAt: victim.recordedAt,
      now: checkedAt,
    })
  ) {
    return null;
  }

  const committed = await commitLockedProximity({
    orderId: order.id,
    checkedAt,
    recordedAt: victim.recordedAt,
    latitude: victim.latitude,
    longitude: victim.longitude,
    accuracyMeters: victim.accuracyMeters ?? undefined,
    previousClock: previousClockOf(order),
    nextClock: null,
    isSimulation: false,
    source: "INMATE_PHONE",
    inmateDriven: true,
    lookup: {
      kind: "ok",
      distanceMeters: haversineDistanceMeters(
        victim.latitude,
        victim.longitude,
        input.latitude,
        input.longitude,
      ),
      inmateLatitude: input.latitude,
      inmateLongitude: input.longitude,
      externalTimestamp: input.recordedAt,
    },
  });
  await afterCommit({
    order,
    actor: { type: "DEVICE", deviceId: input.inmateDeviceId },
    committed,
    checkedAt,
    coords: {
      latitude: victim.latitude,
      longitude: victim.longitude,
      accuracyMeters: victim.accuracyMeters ?? undefined,
      recordedAt: victim.recordedAt,
    },
  });
  return committed;
}
