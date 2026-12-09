import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

import { PrismaClient } from "@/generated/prisma/client";
import { findFieldOfficerDevice } from "@/lib/field-officer-auth";
import { assertFieldOfficerTestDatabase } from "@/services/field-officer-test-database";
import { recordFieldOfficerLocation } from "@/services/field-officer-location";
import { generateFieldOfficerPairingService } from "@/services/field-officer-pairing";
import { createFieldOfficerService, deleteFieldOfficerService } from "@/services/field-officers";
import { listOperationsOfficers } from "@/services/operations";
import { redeemPairingService } from "@/services/pairing";

const url = assertFieldOfficerTestDatabase(
  process.env.FIELD_OFFICER_TEST_DATABASE_URL,
);

const pool = new Pool({ connectionString: url, max: 4 });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
const createdUserIds: string[] = [];

function stamp(label: string) {
  return `${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

after(async () => {
  if (createdUserIds.length > 0) {
    const officers = await db.fieldOfficer.findMany({
      where: { createdById: { in: createdUserIds } },
      select: { id: true },
    });
    const officerIds = officers.map((item) => item.id);
    const orders = await db.protectionOrder.findMany({
      where: { createdById: { in: createdUserIds } },
      select: { id: true },
    });
    const orderIds = orders.map((item) => item.id);
    if (officerIds.length > 0) {
      await db.fieldOfficerDevice.deleteMany({
        where: { fieldOfficerId: { in: officerIds } },
      });
      await db.fieldOfficerPairingToken.deleteMany({
        where: { fieldOfficerId: { in: officerIds } },
      });
      await db.auditLog.deleteMany({
        where: { entityId: { in: officerIds } },
      });
      await db.fieldOfficer.deleteMany({ where: { id: { in: officerIds } } });
    }
    if (orderIds.length > 0) {
      await db.trackingPoint.deleteMany({
        where: { protectionOrderId: { in: orderIds } },
      });
      await db.alert.deleteMany({
        where: { protectionOrderId: { in: orderIds } },
      });
      await db.protectionOrder.deleteMany({ where: { id: { in: orderIds } } });
    }
    await db.auditLog.deleteMany({
      where: { actorUserId: { in: createdUserIds } },
    });
    await db.victim.deleteMany({
      where: { createdById: { in: createdUserIds } },
    });
    await db.inmate.deleteMany({
      where: { createdById: { in: createdUserIds } },
    });
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await db.$disconnect();
  await pool.end();
});

describe("policiais na camada do acompanhamento", () => {
  it("sai do mapa ao ser excluído e conserva alerta e percurso da medida", async () => {
    const name = stamp("board");
    const user = await db.user.create({
      data: { name, email: `${name}@field-officer-test.local` },
    });
    createdUserIds.push(user.id);
    const officer = await createFieldOfficerService(
      { fullName: "Paulo Lima", phone: undefined, corps: "PENAL", radiusMeters: 500 },
      user.id,
      undefined,
      db,
    );
    const generated = await generateFieldOfficerPairingService(
      officer.id,
      {},
      user.id,
      undefined,
      db,
    );
    const redeemed = await redeemPairingService(
      { token: generated.token, platform: "android" },
      undefined,
      db,
    );
    if (!("profile" in redeemed)) assert.fail("perfil ausente");
    await recordFieldOfficerLocation(
      redeemed.deviceToken,
      { latitude: -16.68, longitude: -49.25, accuracyMeters: 20, recordedAt: new Date() },
      db,
    );

    const victim = await db.victim.create({
      data: { fullName: "Vítima Teste", createdById: user.id },
    });
    const inmate = await db.inmate.create({
      data: {
        fullName: "Preso Teste",
        externalInmateId: stamp("inmate"),
        createdById: user.id,
      },
    });
    const order = await db.protectionOrder.create({
      data: {
        victimId: victim.id,
        inmateId: inmate.id,
        radiusMeters: 500,
        status: "ACTIVE",
        createdById: user.id,
      },
    });
    const alert = await db.alert.create({
      data: {
        protectionOrderId: order.id,
        triggerDistanceM: 100,
        lastDistanceM: 80,
        inmateLatitude: -16.681,
        inmateLongitude: -49.251,
        victimLatitude: -16.68,
        victimLongitude: -49.25,
      },
    });
    const point = await db.trackingPoint.create({
      data: {
        protectionOrderId: order.id,
        recordedAt: new Date(),
        zone: "VIOLATION",
        distanceMeters: 80,
        victimLatitude: -16.68,
        victimLongitude: -49.25,
        inmateLatitude: -16.681,
        inmateLongitude: -49.251,
        radiusMeters: 500,
        watchRadiusMeters: 1000,
      },
    });

    const before = await listOperationsOfficers(db);
    assert.equal(before.some((item) => item.id === officer.id), true);

    await deleteFieldOfficerService(officer.id, user.id, undefined, db);

    assert.equal(await findFieldOfficerDevice(redeemed.deviceToken, db), null);
    const after = await listOperationsOfficers(db);
    assert.equal(after.some((item) => item.id === officer.id), false);
    const keptOrder = await db.protectionOrder.findUnique({ where: { id: order.id } });
    const keptAlert = await db.alert.findUnique({ where: { id: alert.id } });
    const keptPoint = await db.trackingPoint.findUnique({ where: { id: point.id } });
    assert.equal(keptOrder?.status, "ACTIVE");
    assert.equal(keptAlert?.status, "OPEN");
    assert.equal(keptPoint?.distanceMeters, 80);
  });
});
