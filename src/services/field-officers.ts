import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { NotFoundError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import type {
  CreateFieldOfficerInput,
  ListFieldOfficersQuery,
  UpdateFieldOfficerInput,
} from "@/modules/field-officers/schemas";
import { createAuditLog } from "@/repositories/audit-log.repository";
import {
  createFieldOfficer,
  findActiveFieldOfficerById,
  listFieldOfficers,
  removeFieldOfficer,
  updateActiveFieldOfficer,
} from "@/repositories/field-officer.repository";
import {
  deviceLinkForActiveOrder,
  monitoringIntervals,
  type DeviceLink,
} from "@/services/proximity-policy";

type AuditMeta = {
  ip?: string | null;
  userAgent?: string | null;
};

type OfficerStore = PrismaClient | Prisma.TransactionClient;

type OfficerRow = NonNullable<Awaited<ReturnType<typeof findActiveFieldOfficerById>>>;

async function clock(db: OfficerStore) {
  const rows = await db.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}

function toPublicOfficer(officer: OfficerRow, now: Date) {
  const device = officer.devices[0] ?? null;
  const deviceLink: DeviceLink = deviceLinkForActiveOrder({
    hasActiveDevice: device != null,
    now,
    lastContactAt: officer.lastContactAt ?? device?.lastSeenAt ?? null,
    lastGpsAt: officer.recordedAt,
    gpsOffAt: officer.gpsOffAt,
    expectedSeconds: monitoringIntervals.farSeconds,
    backgroundEnabled: device?.backgroundEnabled ?? null,
  });

  return {
    id: officer.id,
    publicId: officer.publicId,
    fullName: officer.fullName,
    phone: officer.phone,
    corps: officer.corps,
    radiusMeters: officer.radiusMeters,
    statewide: officer.statewide,
    createdAt: officer.createdAt,
    deviceLink,
  };
}

export async function createFieldOfficerService(
  input: CreateFieldOfficerInput,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  return db.$transaction(async (tx) => {
    const officer = await createFieldOfficer(tx, {
      fullName: input.fullName,
      phone: input.phone,
      corps: input.corps,
      radiusMeters: input.radiusMeters,
      statewide: input.statewide,
      createdById: actorUserId,
    });

    await createAuditLog(
      {
        actorUserId,
        actorType: "USER",
        action: "FIELD_OFFICER_CREATED",
        entityType: "FieldOfficer",
        entityId: officer.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          publicId: officer.publicId,
          fullName: officer.fullName,
          corps: officer.corps,
          statewide: officer.statewide,
          radiusMeters: officer.radiusMeters,
        },
      },
      tx,
    );

    return toPublicOfficer(officer, await clock(tx));
  });
}

export async function updateFieldOfficerService(
  id: string,
  input: UpdateFieldOfficerInput,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  return db.$transaction(async (tx) => {
    const officer = await updateActiveFieldOfficer(tx, id, {
      fullName: input.fullName,
      phone: input.phone === undefined ? undefined : input.phone,
      corps: input.corps,
      statewide: input.statewide,
      radiusMeters: input.radiusMeters,
    });
    if (!officer) {
      throw new NotFoundError("Policial em campo não encontrado");
    }

    await createAuditLog(
      {
        actorUserId,
        actorType: "USER",
        action: "FIELD_OFFICER_UPDATED",
        entityType: "FieldOfficer",
        entityId: officer.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          publicId: officer.publicId,
          changes: input,
        },
      },
      tx,
    );

    return toPublicOfficer(officer, await clock(tx));
  });
}

export async function getFieldOfficerService(id: string) {
  const officer = await findActiveFieldOfficerById(id);
  if (!officer) {
    throw new NotFoundError("Policial em campo não encontrado");
  }
  return toPublicOfficer(officer, await clock(prisma));
}

export async function listFieldOfficersService(params: ListFieldOfficersQuery) {
  const now = await clock(prisma);
  const result = await listFieldOfficers(params);
  return {
    ...result,
    data: result.data.map((officer) => toPublicOfficer(officer, now)),
  };
}

export async function deleteFieldOfficerService(
  id: string,
  actorUserId: string,
  meta?: AuditMeta,
  db: PrismaClient = prisma,
) {
  return db.$transaction(async (tx) => {
    const removed = await removeFieldOfficer(tx, id, await clock(tx));
    if (!removed) {
      throw new NotFoundError("Policial em campo não encontrado");
    }

    await createAuditLog(
      {
        actorUserId,
        actorType: "USER",
        action: "FIELD_OFFICER_REMOVED",
        entityType: "FieldOfficer",
        entityId: removed.id,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        metadata: {
          publicId: removed.publicId,
          fullName: removed.fullName,
          phone: removed.phone,
          radiusMeters: removed.radiusMeters,
          revokedDevices: removed.revokedDevices,
          revokedTokens: removed.revokedTokens,
        },
      },
      tx,
    );

    return { id: removed.id };
  });
}
