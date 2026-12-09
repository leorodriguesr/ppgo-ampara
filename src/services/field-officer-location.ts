import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import {
  clearedFieldRouteData,
  recordFieldSupport,
  routeFollowIsLive,
} from "@/services/field-support-track";
import { monitoringIntervals } from "@/services/proximity-policy";
import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import { findFieldOfficerDevice } from "@/lib/field-officer-auth";

type LocationDb = PrismaClient | Prisma.TransactionClient;

/** Contato e idade do ponto. O envio desejado é 45s; o atraso do sistema não amplia esta janela. */
export const OFFICER_CURRENT_WINDOW_MS = Math.max(
  monitoringIntervals.farSeconds * 2 * 1000,
  90_000,
);

/** Teto já usado no projeto. Acima disso o ponto fica guardado e deixa de ser centro atual. */
export const OFFICER_USABLE_ACCURACY_METERS = 500;

/** Rota iniciada usa o mesmo ciclo da violação. Sem rota, o envio segue em 45s. */
export function officerNextSendSeconds(routeStartedAt: Date | null) {
  if (routeStartedAt) return monitoringIntervals.violationSeconds;
  return monitoringIntervals.farSeconds;
}

export function officerFixIsCurrent(input: {
  now: Date;
  lastContactAt: Date | null;
  recordedAt: Date | null;
  accuracyMeters: number | null;
  radiusMeters: number;
  gpsOffAt: Date | null;
}) {
  if (input.gpsOffAt) return false;
  if (!input.lastContactAt || !input.recordedAt) return false;

  const contactAge = input.now.getTime() - input.lastContactAt.getTime();
  const fixAge = input.now.getTime() - input.recordedAt.getTime();
  if (contactAge < 0 || contactAge > OFFICER_CURRENT_WINDOW_MS) return false;
  if (fixAge < 0 || fixAge > OFFICER_CURRENT_WINDOW_MS) return false;

  const accuracy = input.accuracyMeters;
  if (accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0) return false;
  if (accuracy > OFFICER_USABLE_ACCURACY_METERS) return false;
  if (accuracy > input.radiusMeters) return false;
  return true;
}

export type FieldLocationInput = {
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  recordedAt?: Date | null;
  gpsOff?: boolean;
  backgroundEnabled?: boolean;
};

async function clock(db: LocationDb) {
  const rows = await db.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}

export async function recordFieldOfficerLocation(
  deviceToken: string,
  input: FieldLocationInput,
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

  const hasLatitude = input.latitude !== undefined;
  const hasLongitude = input.longitude !== undefined;
  if (hasLatitude !== hasLongitude) {
    throw new AppError(
      "LOCATION_INCOMPLETE",
      "Latitude e longitude vêm juntas",
      400,
    );
  }

  const now = await clock(db);
  const recordedAt = input.recordedAt ?? now;
  const hasFix = hasLatitude && hasLongitude;
  const previous = await db.fieldOfficer.findFirst({
    where: { id: found.fieldOfficer.id, removedAt: null },
    select: {
      routeStartedAt: true,
      lastContactAt: true,
      recordedAt: true,
    },
  });
  const dropRoute =
    previous?.routeStartedAt != null &&
    !routeFollowIsLive({
      now,
      lastContactAt: previous.lastContactAt,
      recordedAt: previous.recordedAt,
    });

  const updated = await db.fieldOfficer.updateMany({
    where: { id: found.fieldOfficer.id, removedAt: null },
    data: {
      lastContactAt: now,
      ...(dropRoute ? clearedFieldRouteData() : {}),
      ...(input.backgroundEnabled !== undefined
        ? { backgroundEnabled: input.backgroundEnabled }
        : {}),
      ...(hasFix
        ? {
            latitude: input.latitude,
            longitude: input.longitude,
            accuracyMeters: input.accuracyMeters ?? null,
            recordedAt,
            receivedAt: now,
            gpsOffAt: input.gpsOff ? now : null,
          }
        : input.gpsOff
          ? { gpsOffAt: now }
          : {}),
    },
  });
  if (updated.count === 0) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }

  if (hasFix && input.latitude != null && input.longitude != null && !input.gpsOff) {
    await recordFieldSupport(found.fieldOfficer.id, db);
  }

  await db.fieldOfficerDevice.update({
    where: { id: found.id },
    data: {
      lastSeenAt: now,
      ...(input.backgroundEnabled !== undefined
        ? { backgroundEnabled: input.backgroundEnabled }
        : {}),
    },
  });

  const stored = await db.fieldOfficer.findFirst({
    where: { id: found.fieldOfficer.id },
    select: {
      lastContactAt: true,
      recordedAt: true,
      accuracyMeters: true,
      radiusMeters: true,
      statewide: true,
      gpsOffAt: true,
      latitude: true,
      longitude: true,
      routeStartedAt: true,
    },
  });

  return {
    current: officerFixIsCurrent({
      now,
      lastContactAt: stored?.lastContactAt ?? null,
      recordedAt: stored?.recordedAt ?? null,
      accuracyMeters: stored?.accuracyMeters ?? null,
      radiusMeters: stored?.statewide
        ? Math.max(
            stored.radiusMeters ?? found.fieldOfficer.radiusMeters,
            OFFICER_USABLE_ACCURACY_METERS,
          )
        : (stored?.radiusMeters ?? found.fieldOfficer.radiusMeters),
      gpsOffAt: stored?.gpsOffAt ?? null,
    }),
    receivedAt: now.toISOString(),
    nextSendSeconds: officerNextSendSeconds(stored?.routeStartedAt ?? null),
    latitude: stored?.latitude ?? null,
    longitude: stored?.longitude ?? null,
  };
}
