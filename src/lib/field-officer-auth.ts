import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { hashToken } from "@/lib/crypto";
import { AppError, UnauthorizedError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";

type FieldOfficerDb = PrismaClient | Prisma.TransactionClient;

export type FieldOfficerSession = {
  fullName: string;
  radiusMeters: number;
  statewide: boolean;
};

function bearerToken(request: Request) {
  const header = request.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("bearer ")) {
    throw new UnauthorizedError("Token de dispositivo ausente");
  }
  const token = header.slice("bearer ".length).trim();
  if (!token) {
    throw new UnauthorizedError("Token de dispositivo inválido");
  }
  return token;
}

export async function findFieldOfficerDevice(
  deviceToken: string,
  db: FieldOfficerDb = prisma,
) {
  const device = await db.fieldOfficerDevice.findFirst({
    where: { deviceTokenHash: hashToken(deviceToken), status: "ACTIVE" },
    select: {
      id: true,
      fieldOfficer: {
        select: {
          id: true,
          fullName: true,
          radiusMeters: true,
          statewide: true,
          removedAt: true,
        },
      },
    },
  });

  if (!device || device.fieldOfficer.removedAt) return null;
  return device;
}

export async function readFieldOfficerSession(
  deviceToken: string,
  db: FieldOfficerDb = prisma,
): Promise<FieldOfficerSession> {
  const device = await findFieldOfficerDevice(deviceToken, db);
  if (!device) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }

  return {
    fullName: device.fieldOfficer.fullName,
    radiusMeters: device.fieldOfficer.radiusMeters,
    statewide: device.fieldOfficer.statewide,
  };
}

export async function requireFieldOfficerAuth(
  request: Request,
  db: FieldOfficerDb = prisma,
) {
  return readFieldOfficerSession(bearerToken(request), db);
}
