import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { fieldOfficerListWhere } from "@/modules/field-officers/list-where";
import type { CreateFieldOfficerInput } from "@/modules/field-officers/schemas";

const activeDeviceSelect = {
  where: { status: "ACTIVE" as const },
  orderBy: { lastSeenAt: "desc" as const },
  take: 1,
  select: {
    lastSeenAt: true,
    backgroundEnabled: true,
  },
};

const listSelect = {
  id: true,
  publicId: true,
  fullName: true,
  phone: true,
  corps: true,
  radiusMeters: true,
  statewide: true,
  removedAt: true,
  recordedAt: true,
  lastContactAt: true,
  gpsOffAt: true,
  createdAt: true,
  devices: activeDeviceSelect,
} satisfies Prisma.FieldOfficerSelect;

export type FieldOfficerListParams = {
  q?: string;
  page?: number;
  pageSize?: number;
};

type FieldOfficerDb = Prisma.TransactionClient;

export async function createFieldOfficer(
  db: FieldOfficerDb,
  data: {
    fullName: string;
    phone?: string;
    corps: CreateFieldOfficerInput["corps"];
    radiusMeters: number;
    statewide: boolean;
    createdById: string;
  },
) {
  return db.fieldOfficer.create({
    data,
    select: listSelect,
  });
}

export async function updateActiveFieldOfficer(
  db: FieldOfficerDb,
  id: string,
  data: {
    fullName?: string;
    phone?: string | null;
    corps?: CreateFieldOfficerInput["corps"];
    radiusMeters?: number;
    statewide?: boolean;
  },
) {
  const updated = await db.fieldOfficer.updateMany({
    where: { id, removedAt: null },
    data,
  });
  if (updated.count === 0) return null;

  return db.fieldOfficer.findFirst({
    where: { id, removedAt: null },
    select: listSelect,
  });
}

export async function findActiveFieldOfficerById(
  id: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return db.fieldOfficer.findFirst({
    where: { id, removedAt: null },
    select: listSelect,
  });
}

export async function listFieldOfficers(params: FieldOfficerListParams) {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const where = fieldOfficerListWhere(params.q);

  const [total, data] = await Promise.all([
    prisma.fieldOfficer.count({ where }),
    prisma.fieldOfficer.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: listSelect,
    }),
  ]);

  return {
    data,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function removeFieldOfficer(
  db: FieldOfficerDb,
  id: string,
  removedAt: Date,
) {
  const existing = await db.fieldOfficer.findFirst({
    where: { id, removedAt: null },
    select: { id: true, publicId: true, fullName: true, phone: true, radiusMeters: true },
  });
  if (!existing) return null;

  const revokedDevices = await db.fieldOfficerDevice.updateMany({
    where: { fieldOfficerId: id, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt: removedAt },
  });
  const revokedTokens = await db.fieldOfficerPairingToken.updateMany({
    where: { fieldOfficerId: id, status: "PENDING" },
    data: { status: "REVOKED" },
  });
  const removed = await db.fieldOfficer.updateMany({
    where: { id, removedAt: null },
    data: { removedAt },
  });
  if (removed.count === 0) return null;

  return {
    ...existing,
    revokedDevices: revokedDevices.count,
    revokedTokens: revokedTokens.count,
  };
}
