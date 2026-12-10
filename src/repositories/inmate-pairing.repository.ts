import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

type PairingDb = PrismaClient | Prisma.TransactionClient;

const tokenInclude = {
  inmate: {
    select: {
      id: true,
      publicId: true,
      fullName: true,
    },
  },
} satisfies Prisma.InmatePairingTokenInclude;

export async function createInmatePairingToken(
  db: PairingDb,
  data: {
    inmateId: string;
    tokenHash: string;
    expiresAt: Date;
    createdById?: string | null;
  },
) {
  return db.inmatePairingToken.create({
    data: {
      inmateId: data.inmateId,
      tokenHash: data.tokenHash,
      expiresAt: data.expiresAt,
      createdById: data.createdById,
      status: "PENDING",
    },
  });
}

export async function findInmatePairingTokenByHash(
  tokenHash: string,
  db: PairingDb = prisma,
) {
  return db.inmatePairingToken.findUnique({
    where: { tokenHash },
    include: tokenInclude,
  });
}

export async function revokePendingInmatePairingTokens(
  inmateId: string,
  db: PairingDb = prisma,
) {
  return db.inmatePairingToken.updateMany({
    where: { inmateId, status: "PENDING" },
    data: { status: "REVOKED" },
  });
}

export async function markInmatePairingTokenRedeemed(id: string, db: PairingDb) {
  return db.inmatePairingToken.update({
    where: { id },
    data: { status: "REDEEMED", redeemedAt: new Date() },
  });
}

export async function markInmatePairingTokenExpired(id: string, db: PairingDb) {
  return db.inmatePairingToken.update({
    where: { id },
    data: { status: "EXPIRED" },
  });
}

export async function countActiveInmateDevices(
  inmateId: string,
  db: PairingDb = prisma,
) {
  return db.inmateDevice.count({
    where: { inmateId, status: "ACTIVE" },
  });
}

export async function listInmateDevices(inmateId: string, db: PairingDb = prisma) {
  return db.inmateDevice.findMany({
    where: { inmateId },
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

export async function createInmateDevice(
  db: PairingDb,
  data: {
    inmateId: string;
    platform: string;
    deviceBrand?: string | null;
    deviceModel?: string | null;
    pushToken?: string | null;
    deviceTokenHash: string;
    appVersion?: string | null;
  },
) {
  return db.inmateDevice.create({
    data: {
      inmateId: data.inmateId,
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

export async function revokeActiveInmateDevices(
  inmateId: string,
  db: PairingDb,
  revokedAt: Date,
) {
  return db.inmateDevice.updateMany({
    where: { inmateId, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt },
  });
}

export async function findActiveInmatePhoneFix(
  externalInmateId: string,
  db: PairingDb = prisma,
) {
  return db.inmateDevice.findFirst({
    where: {
      status: "ACTIVE",
      inmate: { externalInmateId },
    },
    select: {
      latitude: true,
      longitude: true,
      recordedAt: true,
      receivedAt: true,
      gpsOffAt: true,
    },
  });
}
