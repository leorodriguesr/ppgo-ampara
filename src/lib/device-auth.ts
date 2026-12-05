import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { hashToken } from "@/lib/crypto";
import { isTransientDatabaseError } from "@/lib/db-transient";
import { AppError, UnauthorizedError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import {
  findActiveDeviceByTokenHash,
  touchDeviceLastSeen,
  type ActiveDeviceWithOrder,
} from "@/repositories/device.repository";
import { ensureProtectionOrderNotExpired } from "@/services/protection-order-expiry";

type DeviceAuthDb = PrismaClient | Prisma.TransactionClient;

async function findActiveDevice(tokenHash: string, db: DeviceAuthDb) {
  try {
    const device = await findActiveDeviceByTokenHash(tokenHash, db);
    if (device) return device;
  } catch (error) {
    if (!isTransientDatabaseError(error)) throw error;
  }

  return findActiveDeviceByTokenHash(tokenHash, db);
}

/**
 * Autentica dispositivo via `Authorization: Bearer <deviceToken>`.
 * Exige device ACTIVE e medida protetiva ACTIVE (encerra se o prazo venceu).
 */
export async function requireDeviceAuth(
  request: Request,
  db: DeviceAuthDb = prisma,
): Promise<ActiveDeviceWithOrder> {
  const header = request.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("bearer ")) {
    throw new UnauthorizedError("Token de dispositivo ausente");
  }

  const token = header.slice("bearer ".length).trim();
  if (!token) {
    throw new UnauthorizedError("Token de dispositivo inválido");
  }

  const device = await findActiveDevice(hashToken(token), db);
  if (!device) {
    throw new AppError(
      "DEVICE_UNAUTHORIZED",
      "Dispositivo não autorizado ou acesso revogado",
      401,
    );
  }

  const order = await ensureProtectionOrderNotExpired(device.protectionOrder);
  device.protectionOrder.status = order.status;

  if (order.status === "CLOSED") {
    throw new AppError(
      "ORDER_CLOSED",
      "Medida protetiva encerrada",
      403,
    );
  }

  if (order.status !== "ACTIVE") {
    throw new AppError(
      "ORDER_INACTIVE",
      "Medida protetiva não está ativa para este dispositivo",
      403,
    );
  }

  await touchDeviceLastSeen(device.id);

  return device;
}
