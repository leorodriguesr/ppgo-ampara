import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { retentionConfig } from "@/config/retention";
import { generateOpaqueToken, hashToken } from "@/lib/crypto";
import { AppError, NotFoundError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import type {
  GeneratePairingInput,
  RedeemPairingInput,
} from "@/modules/pairing/schemas";
import {
  countActiveInmateDevices,
  createInmateDevice,
  createInmatePairingToken,
  findInmatePairingTokenByHash,
  listInmateDevices,
  markInmatePairingTokenExpired,
  markInmatePairingTokenRedeemed,
  revokeActiveInmateDevices,
  revokePendingInmatePairingTokens,
} from "@/repositories/inmate-pairing.repository";
import { writeAuditLog } from "@/services/write-audit-log";

type AuditMeta = {
  ip?: string | null;
  userAgent?: string | null;
};

export function inmateQrPayload(token: string) {
  return `mulhersegura://pair?token=${token}`;
}

function resolveTtlSeconds(ttlSeconds?: number) {
  const value = ttlSeconds ?? retentionConfig.pairingTokenTtlSeconds;
  return Math.min(900, Math.max(60, value));
}

async function findInmate(inmateId: string, db: PrismaClient) {
  return db.inmate.findUnique({
    where: { id: inmateId },
    select: { id: true, publicId: true, fullName: true },
  });
}

function isActiveDeviceConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export async function generateInmatePairingService(
  inmateId: string,
  input: GeneratePairingInput,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const inmate = await findInmate(inmateId, db);
  if (!inmate) {
    throw new NotFoundError("Preso não encontrado");
  }

  const ttlSeconds = resolveTtlSeconds(input.ttlSeconds);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const token = generateOpaqueToken();
  const tokenHash = hashToken(token);

  const pairingToken = await db.$transaction(async (tx) => {
    const activeDevices = await countActiveInmateDevices(inmate.id, tx);
    if (activeDevices > 0) {
      throw new AppError(
        "DEVICE_STILL_ACTIVE",
        "Cancele o acesso do app antes de gerar um novo QR de pareamento",
        400,
      );
    }

    await revokePendingInmatePairingTokens(inmate.id, tx);
    return createInmatePairingToken(tx, {
      inmateId: inmate.id,
      tokenHash,
      expiresAt,
      createdById: actorUserId,
    });
  });

  await writeAuditLog(
    {
      actorUserId,
      actorType: "USER",
      action: "PAIRING_TOKEN_GENERATED",
      entityType: "InmatePairingToken",
      entityId: pairingToken.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        inmateId: inmate.id,
        publicId: inmate.publicId,
        expiresAt: expiresAt.toISOString(),
        ttlSeconds,
      },
    },
    db,
  );

  return {
    expiresAt,
    qrPayload: inmateQrPayload(token),
    token,
    ttlSeconds,
  };
}

export async function revokeInmatePairingTokensService(
  inmateId: string,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const inmate = await findInmate(inmateId, db);
  if (!inmate) {
    throw new NotFoundError("Preso não encontrado");
  }

  const result = await revokePendingInmatePairingTokens(inmate.id, db);

  await writeAuditLog(
    {
      actorUserId,
      actorType: "USER",
      action: "PAIRING_TOKEN_REVOKED",
      entityType: "Inmate",
      entityId: inmate.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        publicId: inmate.publicId,
        revokedCount: result.count,
      },
    },
    db,
  );

  return { revokedCount: result.count };
}

export async function listInmateDevicesService(
  inmateId: string,
  db: PrismaClient = prisma,
) {
  const inmate = await findInmate(inmateId, db);
  if (!inmate) {
    throw new NotFoundError("Preso não encontrado");
  }

  const devices = await listInmateDevices(inmate.id, db);
  return {
    data: devices.map(({ pushToken, ...device }) => ({
      ...device,
      hasPushToken: Boolean(pushToken),
    })),
  };
}

export async function revokeInmateDeviceAccessService(
  inmateId: string,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const inmate = await findInmate(inmateId, db);
  if (!inmate) {
    throw new NotFoundError("Preso não encontrado");
  }

  const revokedAt = new Date();
  const revoked = await db.$transaction(async (tx) => {
    const devices = await revokeActiveInmateDevices(inmate.id, tx, revokedAt);
    const tokens = await revokePendingInmatePairingTokens(inmate.id, tx);
    const orders = await tx.protectionOrder.findMany({
      where: {
        inmateId: inmate.id,
        status: "ACTIVE",
        isSimulation: false,
      },
      select: { id: true },
    });
    const orderIds = orders.map((order) => order.id);
    if (orderIds.length > 0) {
      await tx.alert.updateMany({
        where: { protectionOrderId: { in: orderIds }, status: "OPEN" },
        data: { status: "RESOLVED", resolvedAt: revokedAt },
      });
      await tx.protectionOrder.updateMany({
        where: { id: { in: orderIds } },
        data: {
          geofenceState: "SAFE",
          pendingCount: 0,
          lastDistanceM: null,
          lastInmateLatitude: null,
          lastInmateLongitude: null,
          lastInmateAt: null,
          lookupStatus: "UNKNOWN",
        },
      });
    }
    return { devices: devices.count, tokens: tokens.count };
  });

  await writeAuditLog(
    {
      actorUserId,
      actorType: "USER",
      action: "DEVICE_REVOKED",
      entityType: "Inmate",
      entityId: inmate.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        publicId: inmate.publicId,
        revokedDevices: revoked.devices,
        revokedTokens: revoked.tokens,
        reason: "access_cancelled_by_operator",
      },
    },
    db,
  );

  return {
    revokedDevices: revoked.devices,
    revokedTokens: revoked.tokens,
  };
}

export async function redeemInmatePairingService(
  input: RedeemPairingInput,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const tokenHash = hashToken(input.token);
  const pairingToken = await findInmatePairingTokenByHash(tokenHash, db);

  if (!pairingToken) {
    throw new AppError("TOKEN_INVALID", "Token de pareamento inválido", 401);
  }

  if (pairingToken.status === "REDEEMED") {
    throw new AppError("TOKEN_USED", "Token de pareamento já utilizado", 409);
  }

  if (pairingToken.status === "REVOKED" || pairingToken.status === "EXPIRED") {
    throw new AppError("TOKEN_INVALID", "Token de pareamento inválido", 401);
  }

  if (pairingToken.expiresAt.getTime() <= Date.now()) {
    await markInmatePairingTokenExpired(pairingToken.id, db);
    throw new AppError("TOKEN_EXPIRED", "Token de pareamento expirado", 410);
  }

  const inmate = pairingToken.inmate;
  const deviceToken = generateOpaqueToken();
  const deviceTokenHash = hashToken(deviceToken);

  let device: {
    created: { publicId: string };
    revokedCount: number;
  };
  try {
    device = await db.$transaction(async (tx) => {
      await markInmatePairingTokenRedeemed(pairingToken.id, tx);
      const revoked = await revokeActiveInmateDevices(inmate.id, tx, new Date());
      const created = await createInmateDevice(tx, {
        inmateId: inmate.id,
        platform: input.platform,
        deviceBrand: input.deviceBrand,
        deviceModel: input.deviceModel,
        pushToken: input.pushToken,
        deviceTokenHash,
        appVersion: input.appVersion,
      });
      return { created, revokedCount: revoked.count };
    });
  } catch (error) {
    if (isActiveDeviceConflict(error)) {
      throw new AppError(
        "DEVICE_STILL_ACTIVE",
        "Já existe um aparelho ativo para este preso",
        409,
      );
    }
    throw error;
  }

  if (device.revokedCount > 0) {
    await writeAuditLog(
      {
        actorType: "SYSTEM",
        action: "DEVICE_REVOKED",
        entityType: "Inmate",
        entityId: inmate.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          publicId: inmate.publicId,
          revokedCount: device.revokedCount,
          reason: "replaced_by_new_pairing",
        },
      },
      db,
    );
  }

  await writeAuditLog(
    {
      actorType: "DEVICE",
      action: "PAIRING_TOKEN_REDEEMED",
      entityType: "InmatePairingToken",
      entityId: pairingToken.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        inmateId: inmate.id,
        publicId: inmate.publicId,
        devicePublicId: device.created.publicId,
        platform: input.platform,
      },
    },
    db,
  );

  return {
    profile: "inmate" as const,
    deviceToken,
    devicePublicId: device.created.publicId,
    radiusMeters: 0,
    fullName: inmate.fullName,
  };
}
