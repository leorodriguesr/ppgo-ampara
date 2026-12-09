import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { retentionConfig } from "@/config/retention";
import { generateOpaqueToken, hashToken } from "@/lib/crypto";
import { AppError, NotFoundError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import type {
  GeneratePairingInput,
  RedeemPairingInput,
} from "@/modules/pairing/schemas";
import { findActiveFieldOfficerById } from "@/repositories/field-officer.repository";
import {
  countActiveFieldOfficerDevices,
  createFieldOfficerDevice,
  createFieldOfficerPairingToken,
  findFieldOfficerPairingTokenByHash,
  listFieldOfficerDevices,
  markFieldOfficerPairingTokenExpired,
  markFieldOfficerPairingTokenRedeemed,
  revokeActiveFieldOfficerDevices,
  revokePendingFieldOfficerPairingTokens,
} from "@/repositories/field-officer-pairing.repository";
import { writeAuditLog } from "@/services/write-audit-log";

type AuditMeta = {
  ip?: string | null;
  userAgent?: string | null;
};

export function fieldOfficerQrPayload(token: string) {
  return `mulhersegura://pair?token=${token}`;
}

function resolveTtlSeconds(ttlSeconds?: number) {
  const value = ttlSeconds ?? retentionConfig.pairingTokenTtlSeconds;
  return Math.min(900, Math.max(60, value));
}

function isActiveDeviceConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export async function generateFieldOfficerPairingService(
  fieldOfficerId: string,
  input: GeneratePairingInput,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const officer = await findActiveFieldOfficerById(fieldOfficerId, db);
  if (!officer) {
    throw new NotFoundError("Policial não encontrado");
  }

  const ttlSeconds = resolveTtlSeconds(input.ttlSeconds);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const token = generateOpaqueToken();
  const tokenHash = hashToken(token);

  const pairingToken = await db.$transaction(async (tx) => {
    const activeDevices = await countActiveFieldOfficerDevices(officer.id, tx);
    if (activeDevices > 0) {
      throw new AppError(
        "DEVICE_STILL_ACTIVE",
        "Cancele o acesso do app antes de gerar um novo QR de pareamento",
        400,
      );
    }

    await revokePendingFieldOfficerPairingTokens(officer.id, tx);
    return createFieldOfficerPairingToken(tx, {
      fieldOfficerId: officer.id,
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
      entityType: "FieldOfficerPairingToken",
      entityId: pairingToken.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        fieldOfficerId: officer.id,
        publicId: officer.publicId,
        expiresAt: expiresAt.toISOString(),
        ttlSeconds,
      },
    },
    db,
  );

  return {
    expiresAt,
    qrPayload: fieldOfficerQrPayload(token),
    token,
    ttlSeconds,
  };
}

export async function revokeFieldOfficerPairingTokensService(
  fieldOfficerId: string,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const officer = await findActiveFieldOfficerById(fieldOfficerId, db);
  if (!officer) {
    throw new NotFoundError("Policial não encontrado");
  }

  const result = await revokePendingFieldOfficerPairingTokens(officer.id, db);

  await writeAuditLog(
    {
      actorUserId,
      actorType: "USER",
      action: "PAIRING_TOKEN_REVOKED",
      entityType: "FieldOfficer",
      entityId: officer.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        publicId: officer.publicId,
        revokedCount: result.count,
      },
    },
    db,
  );

  return { revokedCount: result.count };
}

export async function listFieldOfficerDevicesService(
  fieldOfficerId: string,
  db: PrismaClient = prisma,
) {
  const officer = await findActiveFieldOfficerById(fieldOfficerId, db);
  if (!officer) {
    throw new NotFoundError("Policial não encontrado");
  }

  const devices = await listFieldOfficerDevices(officer.id, db);
  return {
    data: devices.map(({ pushToken, ...device }) => ({
      ...device,
      hasPushToken: Boolean(pushToken),
    })),
  };
}

export async function revokeFieldOfficerDeviceAccessService(
  fieldOfficerId: string,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const officer = await findActiveFieldOfficerById(fieldOfficerId, db);
  if (!officer) {
    throw new NotFoundError("Policial não encontrado");
  }

  const revokedAt = new Date();
  const revoked = await db.$transaction(async (tx) => {
    const devices = await revokeActiveFieldOfficerDevices(
      officer.id,
      tx,
      revokedAt,
    );
    const tokens = await revokePendingFieldOfficerPairingTokens(officer.id, tx);
    return { devices: devices.count, tokens: tokens.count };
  });

  await writeAuditLog(
    {
      actorUserId,
      actorType: "USER",
      action: "DEVICE_REVOKED",
      entityType: "FieldOfficer",
      entityId: officer.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        publicId: officer.publicId,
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

export async function redeemFieldOfficerPairingService(
  input: RedeemPairingInput,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  const tokenHash = hashToken(input.token);
  const pairingToken = await findFieldOfficerPairingTokenByHash(tokenHash, db);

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
    await markFieldOfficerPairingTokenExpired(pairingToken.id, db);
    throw new AppError("TOKEN_EXPIRED", "Token de pareamento expirado", 410);
  }

  const officer = pairingToken.fieldOfficer;
  if (officer.removedAt) {
    throw new AppError(
      "OFFICER_NOT_PAIRABLE",
      "Este policial não está disponível para pareamento",
      400,
    );
  }

  const deviceToken = generateOpaqueToken();
  const deviceTokenHash = hashToken(deviceToken);

  let device: {
    created: { publicId: string };
    revokedCount: number;
  };
  try {
    device = await db.$transaction(async (tx) => {
      await markFieldOfficerPairingTokenRedeemed(pairingToken.id, tx);
      const revoked = await revokeActiveFieldOfficerDevices(
        officer.id,
        tx,
        new Date(),
      );
      const created = await createFieldOfficerDevice(tx, {
        fieldOfficerId: officer.id,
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
        "Já existe um aparelho ativo para este policial",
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
        entityType: "FieldOfficer",
        entityId: officer.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          publicId: officer.publicId,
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
      entityType: "FieldOfficerPairingToken",
      entityId: pairingToken.id,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      metadata: {
        fieldOfficerId: officer.id,
        publicId: officer.publicId,
        devicePublicId: device.created.publicId,
        platform: input.platform,
      },
    },
    db,
  );

  return {
    profile: "officer" as const,
    deviceToken,
    devicePublicId: device.created.publicId,
    radiusMeters: officer.radiusMeters,
    fullName: officer.fullName,
  };
}
