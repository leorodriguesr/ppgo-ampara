import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { AppError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import { findInmateDevice } from "@/lib/inmate-device-auth";
import { monitoringIntervals } from "@/services/proximity-policy";
import { freshInmatePhoneFix } from "@/services/inmate-phone-fix";
import { checkProximityFromInmatePhone } from "@/services/proximity";

type LocationDb = PrismaClient | Prisma.TransactionClient;

export function inmatePhoneNextSendSeconds() {
  return monitoringIntervals.violationSeconds;
}

export type InmatePhoneLocationInput = {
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

export async function recordInmatePhoneLocation(
  deviceToken: string,
  input: InmatePhoneLocationInput,
  db: PrismaClient = prisma,
) {
  const found = await findInmateDevice(deviceToken, db);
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
  const hasFix = hasLatitude && hasLongitude && !input.gpsOff;

  await db.inmateDevice.update({
    where: { id: found.id },
    data: {
      lastSeenAt: now,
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
            gpsOffAt: null,
          }
        : input.gpsOff
          ? { gpsOffAt: now }
          : {}),
    },
  });

  if (hasFix && input.latitude != null && input.longitude != null) {
    const orders = await db.protectionOrder.findMany({
      where: {
        inmateId: found.inmate.id,
        isSimulation: false,
        status: "ACTIVE",
      },
      select: { id: true },
    });
    await db.protectionOrder.updateMany({
      where: { id: { in: orders.map((order) => order.id) } },
      data: {
        lastInmateLatitude: input.latitude,
        lastInmateLongitude: input.longitude,
        lastInmateAt: now,
        lookupStatus: "OK",
      },
    });
    for (const order of orders) {
      await checkProximityFromInmatePhone({
        orderId: order.id,
        inmateDeviceId: found.id,
        latitude: input.latitude,
        longitude: input.longitude,
        recordedAt,
      });
    }
  }

  const stored = await db.inmateDevice.findFirst({
    where: { id: found.id },
    select: {
      latitude: true,
      longitude: true,
      recordedAt: true,
      receivedAt: true,
      gpsOffAt: true,
    },
  });

  const current = stored
    ? freshInmatePhoneFix({
        now,
        latitude: stored.latitude,
        longitude: stored.longitude,
        recordedAt: stored.recordedAt,
        receivedAt: stored.receivedAt,
        gpsOffAt: stored.gpsOffAt,
      })
    : null;

  return {
    current: current != null,
    receivedAt: now.toISOString(),
    nextSendSeconds: inmatePhoneNextSendSeconds(),
    latitude: stored?.latitude ?? null,
    longitude: stored?.longitude ?? null,
  };
}
