import type { GeofenceState, LocationGap, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { NotFoundError } from "@/lib/errors";
import {
  decideFoundGeofence,
  intervalAfterAbsence,
  intervalAfterFailure,
  intervalAfterFix,
  isNewerFix,
  planGeofenceCommit,
  stateAfterAbsence,
  type ClockSample,
  type FixAgeBasis,
  type VictimFixProblem,
} from "@/services/proximity-policy";

type ClockWrite = {
  deviceClockOffsetMs?: number;
  deviceClockObservedAt?: Date;
};

export type ProximityCommitInput = {
  orderId: string;
  checkedAt: Date;
  recordedAt: Date;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  deviceTime?: Date | null;
  fixAgeMs?: number | null;
  fixAgeUncertaintyMs?: number | null;
  fixAgeBasis?: FixAgeBasis | null;
  previousClock: ClockSample | null;
  nextClock: ClockSample | null;
  isSimulation: boolean;
  source?: string;
  /** O preso enviou a posição. O GPS da vítima não muda neste commit. */
  inmateDriven?: boolean;
  lookup:
    | { kind: "prechecked" }
    | {
        kind: "ok";
        distanceMeters: number;
        inmateLatitude: number;
        inmateLongitude: number;
        externalTimestamp: Date | null;
      }
    | { kind: "out_of_window" }
    | { kind: "failed" };
};

type AlertRow = {
  id: string;
  publicId: string;
  status: string;
  openedAt: Date;
  lastDistanceM: number;
  inmateLatitude: number | null;
  inmateLongitude: number | null;
  externalTimestamp: Date | null;
  updatedAt: Date;
};

export type ProximityCommitResult = {
  action: "contact" | "superseded" | "applied" | "out_of_window" | "lookup_failed";
  problem: VictimFixProblem | null;
  geofenceState: GeofenceState;
  pendingCount: number;
  lastDistanceM: number | null;
  lastGpsAt: Date | null;
  lookupStatus: "UNKNOWN" | "OK" | "OUT_OF_WINDOW" | "FAILED";
  locationGap: LocationGap;
  radiusMeters: number;
  watchRadiusMeters: number;
  nextCheckSuggestedSeconds: number;
  alert: AlertRow | null;
  alertEvent:
    | { type: "opened"; id: string }
    | { type: "refreshed"; id: string; previousUpdatedAt: Date }
    | { type: "resolved"; id: string }
    | null;
  applied: {
    previousState: GeofenceState;
    distanceMeters: number;
    inmateLatitude: number;
    inmateLongitude: number;
    externalTimestamp: Date | null;
    previousDistanceMeters: number | null;
    evaluation: ReturnType<typeof decideFoundGeofence>;
  } | null;
};

function clockData(sample: ClockSample | null): ClockWrite {
  if (!sample) return {};
  return {
    deviceClockOffsetMs: Math.round(sample.offsetMs),
    deviceClockObservedAt: sample.observedAt,
  };
}

function alertOf(alert: AlertRow | null, open: boolean): AlertRow | null {
  if (!alert || !open) return null;
  return alert;
}

export async function commitLockedProximity(
  input: ProximityCommitInput,
  db: Pick<typeof prisma, "$transaction"> = prisma,
): Promise<ProximityCommitResult> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "protection_order" WHERE id = ${input.orderId} FOR UPDATE
    `;
    const locked = await tx.protectionOrder.findUnique({
      where: { id: input.orderId },
    });
    if (!locked) {
      throw new NotFoundError("Medida protetiva não encontrada");
    }

    const openAlert = await tx.alert.findFirst({
      where: { protectionOrderId: input.orderId, status: "OPEN" },
      orderBy: { openedAt: "desc" },
    });
    const clocks = clockData(input.nextClock);
    const base = {
      geofenceState: locked.geofenceState,
      pendingCount: locked.pendingCount,
      lastDistanceM: locked.lastDistanceM,
      lastGpsAt: locked.lastGpsAt,
      lookupStatus: locked.lookupStatus,
      locationGap: locked.locationGap,
      radiusMeters: locked.radiusMeters,
      watchRadiusMeters: locked.watchRadiusMeters,
      alert: openAlert,
    };

    if (input.lookup.kind === "prechecked" || input.lookup.kind === "ok") {
      const plan =
        input.inmateDriven && input.lookup.kind === "ok"
          ? {
              kind: "apply" as const,
              evaluation: decideFoundGeofence({
                radiusMeters: locked.radiusMeters,
                watchRadiusMeters: locked.watchRadiusMeters,
                distanceMeters: input.lookup.distanceMeters,
                currentState: locked.geofenceState,
                pendingCount: locked.pendingCount,
              }),
            }
          : planGeofenceCommit({
              locked,
              recordedAt: input.recordedAt,
              now: input.checkedAt,
              accuracyMeters: input.accuracyMeters,
              distanceMeters:
                input.lookup.kind === "ok" ? input.lookup.distanceMeters : 0,
              deviceTime: input.deviceTime,
              fixAgeMs: input.fixAgeMs,
              fixAgeUncertaintyMs: input.fixAgeUncertaintyMs,
              fixAgeBasis: input.fixAgeBasis,
              clock: input.previousClock,
            });

      if (input.lookup.kind === "prechecked" && plan.kind === "apply") {
        throw new Error("Coordenada válida não pode ser commitada antes da consulta");
      }

      if (plan.kind === "superseded") {
        await touchContact(tx, input.orderId, input.checkedAt, clocks);
        return result(
          base,
          "superseded",
          null,
          nextCheckForCurrent(locked),
        );
      }

      if (plan.kind === "contact") {
        const locationGap = plan.gap ?? locked.locationGap;
        await tx.protectionOrder.update({
          where: { id: input.orderId },
          data: {
            lastContactAt: input.checkedAt,
            lastCheckAt: input.checkedAt,
            locationGap,
            ...clocks,
          },
        });
        return result(
          { ...base, locationGap },
          "contact",
          plan.problem,
          intervalAfterFailure(),
        );
      }

      if (input.lookup.kind !== "ok") {
        await touchContact(tx, input.orderId, input.checkedAt, clocks);
        return result(base, "superseded", null, intervalAfterFailure());
      }

      const evaluation = plan.evaluation;
      const lookup = input.lookup;
      await tx.protectionOrder.update({
        where: { id: input.orderId },
        data: {
          geofenceState: evaluation.nextState,
          pendingCount: evaluation.pendingCount,
          lastCheckAt: input.checkedAt,
          lastDistanceM: lookup.distanceMeters,
          lastInmateLatitude: lookup.inmateLatitude,
          lastInmateLongitude: lookup.inmateLongitude,
          lastInmateAt: input.checkedAt,
          lookupStatus: "OK",
          ...(input.inmateDriven
            ? {}
            : {
                lastContactAt: input.checkedAt,
                lastGpsAt: input.recordedAt,
                gpsOffAt: null,
                locationGap: "NONE" as const,
              }),
          ...(input.isSimulation && input.source === "APP" && !input.inmateDriven
            ? {
                simVictimLatitude: input.latitude,
                simVictimLongitude: input.longitude,
                simVictimAt: input.recordedAt,
              }
            : {}),
          ...clocks,
        },
      });

      let alert = openAlert;
      let alertEvent: ProximityCommitResult["alertEvent"] = null;
      if (evaluation.shouldOpenAlert && !alert) {
        alert = await tx.alert.create({
          data: {
            protectionOrderId: input.orderId,
            status: "OPEN",
            triggerDistanceM: lookup.distanceMeters,
            lastDistanceM: lookup.distanceMeters,
            inmateLatitude: lookup.inmateLatitude,
            inmateLongitude: lookup.inmateLongitude,
            victimLatitude: input.latitude,
            victimLongitude: input.longitude,
            externalTimestamp: lookup.externalTimestamp,
            consecutiveHits: evaluation.pendingCount,
          },
        });
        alertEvent = { type: "opened", id: alert.id };
      } else if (
        alert &&
        evaluation.nextState === "VIOLATING" &&
        !evaluation.shouldResolveAlert
      ) {
        const previousUpdatedAt = alert.updatedAt;
        alert = await tx.alert.update({
          where: { id: alert.id },
          data: {
            lastDistanceM: lookup.distanceMeters,
            inmateLatitude: lookup.inmateLatitude,
            inmateLongitude: lookup.inmateLongitude,
            victimLatitude: input.latitude,
            victimLongitude: input.longitude,
            externalTimestamp: lookup.externalTimestamp,
          },
        });
        alertEvent = {
          type: "refreshed",
          id: alert.id,
          previousUpdatedAt,
        };
      }

      let alertOpen = true;
      if (evaluation.shouldResolveAlert && alert) {
        alert = await tx.alert.update({
          where: { id: alert.id },
          data: { status: "RESOLVED", resolvedAt: input.checkedAt },
        });
        alertEvent = { type: "resolved", id: alert.id };
        alertOpen = false;
      }

      if (evaluation.persistFix && !input.inmateDriven) {
        await tx.victimLocation.create({
          data: {
            protectionOrderId: input.orderId,
            latitude: input.latitude,
            longitude: input.longitude,
            accuracyMeters: input.accuracyMeters ?? null,
            recordedAt: input.recordedAt,
            source: input.source ?? "APP",
          },
        });
      }

      return {
        ...result(
          {
            ...base,
            geofenceState: evaluation.nextState,
            pendingCount: evaluation.pendingCount,
            lastDistanceM: lookup.distanceMeters,
            lastGpsAt: input.recordedAt,
            lookupStatus: "OK",
            locationGap: "NONE",
            alert: alertOf(alert, alertOpen),
          },
          "applied",
          null,
          evaluation.nextCheckSeconds,
        ),
        alertEvent,
        applied: {
          previousState: locked.geofenceState,
          distanceMeters: lookup.distanceMeters,
          inmateLatitude: lookup.inmateLatitude,
          inmateLongitude: lookup.inmateLongitude,
          externalTimestamp: lookup.externalTimestamp,
          previousDistanceMeters: locked.lastDistanceM,
          evaluation,
        },
      };
    }

    if (!isNewerFix(input.recordedAt, locked.lastGpsAt)) {
      await touchContact(tx, input.orderId, input.checkedAt, clocks);
      return result(base, "superseded", null, nextCheckForCurrent(locked));
    }

    if (input.lookup.kind === "out_of_window") {
      const nextState = stateAfterAbsence(locked.geofenceState);
      const keepViolation =
        nextState === "VIOLATING" || nextState === "PENDING_SAFE";
      await tx.protectionOrder.update({
        where: { id: input.orderId },
        data: {
          geofenceState: nextState,
          pendingCount: keepViolation ? locked.pendingCount : 0,
          lastCheckAt: input.checkedAt,
          lastDistanceM: keepViolation ? locked.lastDistanceM : null,
          lookupStatus: "OUT_OF_WINDOW",
          lastContactAt: input.checkedAt,
          lastGpsAt: input.recordedAt,
          gpsOffAt: null,
          locationGap: "NONE",
          ...clocks,
        },
      });
      return result(
        {
          ...base,
          geofenceState: nextState,
          pendingCount: keepViolation ? locked.pendingCount : 0,
          lastDistanceM: keepViolation ? locked.lastDistanceM : null,
          lastGpsAt: input.recordedAt,
          lookupStatus: "OUT_OF_WINDOW",
          locationGap: "NONE",
          alert: keepViolation ? openAlert : null,
        },
        "out_of_window",
        null,
        intervalAfterAbsence(locked.geofenceState),
      );
    }

    await tx.protectionOrder.update({
      where: { id: input.orderId },
      data: {
        lastCheckAt: input.checkedAt,
        lookupStatus: "FAILED",
        lastContactAt: input.checkedAt,
        lastGpsAt: input.recordedAt,
        gpsOffAt: null,
        locationGap: "NONE",
        ...clocks,
      },
    });
    return result(
      {
        ...base,
        lastGpsAt: input.recordedAt,
        lookupStatus: "FAILED",
        locationGap: "NONE",
      },
      "lookup_failed",
      null,
      intervalAfterFailure(),
    );
  });
}

function touchContact(
  tx: Prisma.TransactionClient,
  orderId: string,
  checkedAt: Date,
  clocks: ClockWrite,
) {
  return tx.protectionOrder.update({
    where: { id: orderId },
    data: {
      lastContactAt: checkedAt,
      lastCheckAt: checkedAt,
      ...clocks,
    },
  });
}

function result(
  base: {
    geofenceState: GeofenceState;
    pendingCount: number;
    lastDistanceM: number | null;
    lastGpsAt: Date | null;
    lookupStatus: ProximityCommitResult["lookupStatus"];
    locationGap: LocationGap;
    radiusMeters: number;
    watchRadiusMeters: number;
    alert: AlertRow | null;
  },
  action: ProximityCommitResult["action"],
  problem: VictimFixProblem | null,
  nextCheckSuggestedSeconds: number,
): ProximityCommitResult {
  return {
    action,
    problem,
    geofenceState: base.geofenceState,
    pendingCount: base.pendingCount,
    lastDistanceM: base.lastDistanceM,
    lastGpsAt: base.lastGpsAt,
    lookupStatus: base.lookupStatus,
    locationGap: base.locationGap,
    radiusMeters: base.radiusMeters,
    watchRadiusMeters: base.watchRadiusMeters,
          nextCheckSuggestedSeconds,
          alert: base.alert,
          alertEvent: null,
          applied: null,
        };
}

export function nextCheckForCurrent(input: {
  geofenceState: GeofenceState;
  lastDistanceM: number | null;
  watchRadiusMeters: number;
}) {
  if (input.lastDistanceM == null) return intervalAfterFailure();
  return intervalAfterFix(
    input.geofenceState,
    input.lastDistanceM,
    input.watchRadiusMeters,
  );
}
