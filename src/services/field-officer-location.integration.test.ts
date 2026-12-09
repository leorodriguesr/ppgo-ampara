import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

import { PrismaClient } from "@/generated/prisma/client";
import { AppError } from "@/lib/errors";
import { assertFieldOfficerTestDatabase } from "@/services/field-officer-test-database";
import { generateFieldOfficerPairingService } from "@/services/field-officer-pairing";
import { recordFieldOfficerLocation } from "@/services/field-officer-location";
import { createFieldOfficerService } from "@/services/field-officers";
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

async function pairedOfficer() {
  const name = stamp("location");
  const actor = await db.user.create({
    data: { name, email: `${name}@field-officer-test.local` },
  });
  createdUserIds.push(actor.id);
  const officer = await createFieldOfficerService(
    { fullName: "Paulo Lima", phone: undefined, corps: "PENAL", radiusMeters: 300 },
    actor.id,
    undefined,
    db,
  );
  const generated = await generateFieldOfficerPairingService(
    officer.id,
    {},
    actor.id,
    undefined,
    db,
  );
  const redeemed = await redeemPairingService(
    { token: generated.token, platform: "android" },
    undefined,
    db,
  );
  if (!("profile" in redeemed)) {
    assert.fail("o resgate não devolveu o perfil do policial");
  }
  return { officerId: officer.id, deviceToken: redeemed.deviceToken };
}

after(async () => {
  if (createdUserIds.length > 0) {
    const officers = await db.fieldOfficer.findMany({
      where: { createdById: { in: createdUserIds } },
      select: { id: true },
    });
    const officerIds = officers.map((item) => item.id);
    if (officerIds.length > 0) {
      await db.fieldOfficerDevice.deleteMany({
        where: { fieldOfficerId: { in: officerIds } },
      });
      await db.fieldOfficerPairingToken.deleteMany({
        where: { fieldOfficerId: { in: officerIds } },
      });
      await db.fieldOfficer.deleteMany({ where: { id: { in: officerIds } } });
    }
    await db.auditLog.deleteMany({
      where: { actorUserId: { in: createdUserIds } },
    });
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await db.$disconnect();
  await pool.end();
});

describe("localização do policial no Postgres de teste", () => {
  it("grava ponto antigo e não o trata como posição atual", async () => {
    const { officerId, deviceToken } = await pairedOfficer();
    const recordedAt = new Date(Date.now() - 3 * 60 * 1000);

    const result = await recordFieldOfficerLocation(
      deviceToken,
      {
        latitude: -16.68,
        longitude: -49.25,
        accuracyMeters: 20,
        recordedAt,
        backgroundEnabled: true,
      },
      db,
    );

    const stored = await db.fieldOfficer.findUnique({ where: { id: officerId } });
    assert.equal(result.current, false);
    assert.equal(stored?.latitude, -16.68);
    assert.equal(stored?.longitude, -49.25);
    assert.ok(stored?.recordedAt && stored.recordedAt.getTime() <= recordedAt.getTime() + 1000);
    assert.ok(stored?.receivedAt && stored.receivedAt.getTime() > recordedAt.getTime());
  });

  it("marca posição atual dentro de 90 segundos e recusa precisão inutilizável", async () => {
    const { officerId, deviceToken } = await pairedOfficer();

    const fresh = await recordFieldOfficerLocation(
      deviceToken,
      {
        latitude: -16.7,
        longitude: -49.3,
        accuracyMeters: 30,
        recordedAt: new Date(),
      },
      db,
    );
    assert.equal(fresh.current, true);

    const coarse = await recordFieldOfficerLocation(
      deviceToken,
      {
        latitude: -16.71,
        longitude: -49.31,
        accuracyMeters: 800,
        recordedAt: new Date(),
      },
      db,
    );
    const wide = await db.fieldOfficer.findUnique({ where: { id: officerId } });
    assert.equal(coarse.current, false);
    assert.equal(wide?.accuracyMeters, 800);
    assert.equal(wide?.latitude, -16.71);

    const outsideRadius = await recordFieldOfficerLocation(
      deviceToken,
      {
        latitude: -16.72,
        longitude: -49.32,
        accuracyMeters: 400,
        recordedAt: new Date(),
      },
      db,
    );
    assert.equal(outsideRadius.current, false);
  });

  it("recusa o token da vítima", async () => {
    const name = stamp("victim-location");
    const actor = await db.user.create({
      data: { name, email: `${name}@field-officer-test.local` },
    });
    createdUserIds.push(actor.id);
    const victim = await db.victim.create({
      data: { fullName: "Vítima Teste", createdById: actor.id },
    });
    const inmate = await db.inmate.create({
      data: {
        fullName: "Preso Teste",
        externalInmateId: stamp("inmate"),
        createdById: actor.id,
      },
    });
    const order = await db.protectionOrder.create({
      data: {
        victimId: victim.id,
        inmateId: inmate.id,
        radiusMeters: 500,
        status: "ACTIVE",
        createdById: actor.id,
      },
    });
    const plain = stamp("victim-token");
    const { hashToken } = await import("@/lib/crypto");
    await db.pairingToken.create({
      data: {
        protectionOrderId: order.id,
        tokenHash: hashToken(plain),
        expiresAt: new Date(Date.now() + 60_000),
        status: "PENDING",
      },
    });
    const redeemed = await redeemPairingService(
      { token: plain, platform: "android" },
      undefined,
      db,
    );

    await assert.rejects(
      () =>
        recordFieldOfficerLocation(
          redeemed.deviceToken,
          { latitude: 0, longitude: 0, accuracyMeters: 10, recordedAt: new Date() },
          db,
        ),
      (error: unknown) =>
        error instanceof AppError && error.code === "DEVICE_UNAUTHORIZED",
    );

    await db.device.deleteMany({ where: { protectionOrderId: order.id } });
    await db.pairingToken.deleteMany({ where: { protectionOrderId: order.id } });
    await db.protectionOrder.deleteMany({ where: { id: order.id } });
    await db.victim.deleteMany({ where: { id: victim.id } });
    await db.inmate.deleteMany({ where: { id: inmate.id } });
  });
});
