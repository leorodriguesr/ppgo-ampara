import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { hashToken } from "@/lib/crypto";
import { AppError, UnauthorizedError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";

type InmateDb = PrismaClient | Prisma.TransactionClient;

export type InmatePhoneSession = {
  fullName: string;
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

export async function findInmateDevice(deviceToken: string, db: InmateDb = prisma) {
  const device = await db.inmateDevice.findFirst({
    where: { deviceTokenHash: hashToken(deviceToken), status: "ACTIVE" },
    select: {
      id: true,
      inmate: {
        select: {
          id: true,
          fullName: true,
          externalInmateId: true,
        },
      },
    },
  });

  if (!device) return null;
  return device;
}

export async function readInmatePhoneSession(
  deviceToken: string,
  db: InmateDb = prisma,
): Promise<InmatePhoneSession> {
  const device = await findInmateDevice(deviceToken, db);
  if (!device) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }

  return { fullName: device.inmate.fullName };
}

export async function requireInmatePhoneAuth(request: Request, db: InmateDb = prisma) {
  return readInmatePhoneSession(bearerToken(request), db);
}
