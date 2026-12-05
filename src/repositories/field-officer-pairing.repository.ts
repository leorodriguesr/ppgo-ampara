import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

type PairingDb = PrismaClient | Prisma.TransactionClient;

const tokenInclude = {
  fieldOfficer: {
    select: {
      id: true,
      publicId: true,
      fullName: true,
      radiusMeters: true,
      removedAt: true,
    },
  },
} satisfies Prisma.FieldOfficerPairingTokenInclude;

export async function createFieldOfficerPairingToken(
  db: PairingDb,
  data: {
    fieldOfficerId: string;
    tokenHash: string;
    expiresAt: Date;
    createdById?: string | null;
  },
) {
  return db.fieldOfficerPairingToken.create({
    data: {
      fieldOfficerId: data.fieldOfficerId,
      tokenHash: data.tokenHash,
      expiresAt: data.expiresAt,
      createdById: data.createdById,
      status: "PENDING",
    },
  });
}

export async function findFieldOfficerPairingTokenByHash(
  tokenHash: string,
  db: PairingDb = prisma,
) {
  return db.fieldOfficerPairingToken.findUnique({
    where: { tokenHash },
    include: tokenInclude,
  });
}

export async function revokePendingFieldOfficerPairingTokens(
  fieldOfficerId: string,
  db: PairingDb = prisma,
) {
  return db.fieldOfficerPairingToken.updateMany({
    where: { fieldOfficerId, status: "PENDING" },
    data: { status: "REVOKED" },
  });
}

export async function markFieldOfficerPairingTokenRedeemed(
  id: string,
  db: PairingDb,
) {
  return db.fieldOfficerPairingToken.update({
    where: { id },
    data: { status: "REDEEMED", redeemedAt: new Date() },
  });
}

export async function markFieldOfficerPairingTokenExpired(
  id: string,
  db: PairingDb,
) {
  return db.fieldOfficerPairingToken.update({
    where: { id },
    data: { status: "EXPIRED" },
  });
}

export async function countActiveFieldOfficerDevices(
  fieldOfficerId: string,
  db: PairingDb = prisma,
) {
  return db.fieldOfficerDevice.count({
    where: { fieldOfficerId, status: "ACTIVE" },
  });
}

export async function listFieldOfficerDevices(
  fieldOfficerId: string,
  db: PairingDb = prisma,
) {
  return db.fieldOfficerDevice.findMany({
    where: { fieldOfficerId },
    orderBy: { pairedAt: "desc" },
    select: {
      publicId: true,
      platform: true,
      deviceBrand: true,
      deviceModel: true,
      status: true,
      pairedAt: true,
      lastSeenAt: true,
      pushToken: true,
    },
  });
}

export async function createFieldOfficerDevice(
  db: PairingDb,
  data: {
    fieldOfficerId: string;
    platform: string;
    deviceBrand?: string | null;
    deviceModel?: string | null;
    pushToken?: string | null;
    deviceTokenHash: string;
    appVersion?: string | null;
  },
) {
  return db.fieldOfficerDevice.create({
    data: {
      fieldOfficerId: data.fieldOfficerId,
      platform: data.platform,
      deviceBrand: data.deviceBrand,
      deviceModel: data.deviceModel,
      pushToken: data.pushToken,
      deviceTokenHash: data.deviceTokenHash,
      appVersion: data.appVersion,
      status: "ACTIVE",
    },
    select: {
      id: true,
      publicId: true,
      platform: true,
      status: true,
      pairedAt: true,
    },
  });
}

export async function revokeActiveFieldOfficerDevices(
  fieldOfficerId: string,
  db: PairingDb,
  revokedAt: Date,
) {
  return db.fieldOfficerDevice.updateMany({
    where: { fieldOfficerId, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt },
  });
}
