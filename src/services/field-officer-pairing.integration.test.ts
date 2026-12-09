import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

import { PrismaClient } from "@/generated/prisma/client";
import { hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { requireDeviceAuth } from "@/lib/device-auth";
import { readFieldOfficerSession } from "@/lib/field-officer-auth";
import { assertFieldOfficerTestDatabase } from "@/services/field-officer-test-database";
import {
  generateFieldOfficerPairingService,
  revokeFieldOfficerDeviceAccessService,
} from "@/services/field-officer-pairing";
import {
  createFieldOfficerService,
  deleteFieldOfficerService,
} from "@/services/field-officers";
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

async function user(label: string) {
  const name = stamp(label);
  const created = await db.user.create({
    data: { name, email: `${name}@field-officer-test.local` },
  });
  createdUserIds.push(created.id);
  return created;
}

async function officer(actorId: string, fullName = "Ana Souza") {
  return createFieldOfficerService(
    { fullName, phone: "62999999999", corps: "PENAL", radiusMeters: 500 },
    actorId,
    undefined,
    db,
  );
}

async function protectionOrder(actorId: string) {
  const victim = await db.victim.create({
    data: { fullName: "Vítima Teste", createdById: actorId },
  });
  const inmate = await db.inmate.create({
    data: {
      fullName: "Preso Teste",
      externalInmateId: stamp("inmate"),
      createdById: actorId,
    },
  });
  return db.protectionOrder.create({
    data: {
      victimId: victim.id,
      inmateId: inmate.id,
      radiusMeters: 500,
      status: "ACTIVE",
      createdById: actorId,
    },
  });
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

    const officerTokens = officerIds.length
      ? await db.fieldOfficerPairingToken.findMany({
          where: { fieldOfficerId: { in: officerIds } },
          select: { id: true },
        })
      : [];
    const victimTokens = orderIds.length
      ? await db.pairingToken.findMany({
          where: { protectionOrderId: { in: orderIds } },
          select: { id: true },
        })
      : [];
    const auditIds = [
      ...officerIds,
      ...orderIds,
      ...officerTokens.map((item) => item.id),
      ...victimTokens.map((item) => item.id),
    ];

    if (officerIds.length > 0) {
      await db.fieldOfficerDevice.deleteMany({
        where: { fieldOfficerId: { in: officerIds } },
      });
      await db.fieldOfficerPairingToken.deleteMany({
        where: { fieldOfficerId: { in: officerIds } },
      });
      await db.fieldOfficer.deleteMany({ where: { id: { in: officerIds } } });
    }
    if (orderIds.length > 0) {
      await db.device.deleteMany({
        where: { protectionOrderId: { in: orderIds } },
      });
      await db.pairingToken.deleteMany({
        where: { protectionOrderId: { in: orderIds } },
      });
      await db.protectionOrder.deleteMany({ where: { id: { in: orderIds } } });
    }
    if (auditIds.length > 0) {
      await db.auditLog.deleteMany({ where: { entityId: { in: auditIds } } });
    }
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

describe("pareamento do policial no Postgres de teste", () => {
  it("mantém a resposta de resgate da vítima", async () => {
    const actor = await user("victim");
    const order = await protectionOrder(actor.id);
    const token = stamp("victim-token");
    await db.pairingToken.create({
      data: {
        protectionOrderId: order.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 60_000),
        status: "PENDING",
      },
    });

    const result = await redeemPairingService(
      { token, platform: "android" },
      undefined,
      db,
    );

    if (!("protectionOrderPublicId" in result)) {
      assert.fail("a resposta da vítima não trouxe a medida");
    }
    assert.equal(result.protectionOrderPublicId, order.publicId);
    assert.equal(result.radiusMeters, 500);
    assert.equal("profile" in result, false);
    assert.equal(
      await db.fieldOfficerDevice.count({
        where: { deviceTokenHash: hashToken(result.deviceToken) },
      }),
      0,
    );
    await assert.rejects(
      () => readFieldOfficerSession(result.deviceToken, db),
      (error: unknown) =>
        error instanceof AppError && error.code === "DEVICE_UNAUTHORIZED",
    );
  });

  it("grava só o hash e devolve o perfil do policial", async () => {
    const actor = await user("officer");
    const created = await officer(actor.id, "Carlos Lima");
    const generated = await generateFieldOfficerPairingService(
      created.id,
      {},
      actor.id,
      undefined,
      db,
    );

    assert.equal(
      generated.qrPayload,
      `mulhersegura://pair?token=${generated.token}`,
    );
    assert.equal(generated.qrPayload.includes("Carlos"), false);
    assert.equal(generated.ttlSeconds, 300);

    const stored = await db.fieldOfficerPairingToken.findFirst({
      where: { fieldOfficerId: created.id, status: "PENDING" },
    });
    assert.equal(stored?.tokenHash, hashToken(generated.token));
    assert.notEqual(stored?.tokenHash, generated.token);

    const redeemed = await redeemPairingService(
      { token: generated.token, platform: "android" },
      undefined,
      db,
    );

    if (!("profile" in redeemed)) {
      assert.fail("a resposta do policial não trouxe o perfil");
    }
    assert.equal(redeemed.profile, "officer");
    assert.equal(redeemed.fullName, "Carlos Lima");
    assert.equal("protectionOrderPublicId" in redeemed, false);
    assert.equal(redeemed.radiusMeters, 500);
    const device = await db.fieldOfficerDevice.findFirst({
      where: { fieldOfficerId: created.id, status: "ACTIVE" },
    });
    assert.equal(device?.deviceTokenHash, hashToken(redeemed.deviceToken));
    assert.deepEqual(await readFieldOfficerSession(redeemed.deviceToken, db), {
      fullName: "Carlos Lima",
      radiusMeters: 500,
      statewide: false,
    });
    assert.equal(
      (
        await db.fieldOfficerPairingToken.findFirst({
          where: { id: stored?.id },
        })
      )?.status,
      "REDEEMED",
    );
  });

  it("recusa reutilizar o token", async () => {
    const actor = await user("once");
    const created = await officer(actor.id);
    const generated = await generateFieldOfficerPairingService(
      created.id,
      {},
      actor.id,
      undefined,
      db,
    );
    await redeemPairingService(
      { token: generated.token, platform: "ios" },
      undefined,
      db,
    );

    await assert.rejects(
      () =>
        redeemPairingService(
          { token: generated.token, platform: "ios" },
          undefined,
          db,
        ),
      (error: unknown) =>
        error instanceof AppError && error.code === "TOKEN_USED",
    );
  });

  it("rejeita o segundo aparelho ativo pelo índice", async () => {
    const actor = await user("index");
    const created = await officer(actor.id);
    await db.fieldOfficerDevice.create({
      data: {
        fieldOfficerId: created.id,
        platform: "android",
        deviceTokenHash: hashToken(stamp("device-a")),
        status: "ACTIVE",
      },
    });

    await assert.rejects(() =>
      db.fieldOfficerDevice.create({
        data: {
          fieldOfficerId: created.id,
          platform: "android",
          deviceTokenHash: hashToken(stamp("device-b")),
          status: "ACTIVE",
        },
      }),
    );
  });

  it("não gera outro QR enquanto o aparelho está ativo", async () => {
    const actor = await user("replace");
    const created = await officer(actor.id);
    const generated = await generateFieldOfficerPairingService(
      created.id,
      {},
      actor.id,
      undefined,
      db,
    );
    await redeemPairingService(
      { token: generated.token, platform: "android" },
      undefined,
      db,
    );

    await assert.rejects(
      () =>
        generateFieldOfficerPairingService(
          created.id,
          {},
          actor.id,
          undefined,
          db,
        ),
      (error: unknown) =>
        error instanceof AppError && error.code === "DEVICE_STILL_ACTIVE",
    );

    const revoked = await revokeFieldOfficerDeviceAccessService(
      created.id,
      actor.id,
      undefined,
      db,
    );
    assert.equal(revoked.revokedDevices, 1);
    const next = await generateFieldOfficerPairingService(
      created.id,
      {},
      actor.id,
      undefined,
      db,
    );
    assert.equal(next.ttlSeconds, 300);
  });

  it("recusa o token do policial na autenticação da vítima", async () => {
    const actor = await user("auth");
    const created = await officer(actor.id);
    const generated = await generateFieldOfficerPairingService(
      created.id,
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
    const request = new Request("http://ampara.local/api/v1/alerts/active", {
      headers: { authorization: `Bearer ${redeemed.deviceToken}` },
    });

    await assert.rejects(
      () => requireDeviceAuth(request, db),
      (error: unknown) =>
        error instanceof AppError && error.code === "DEVICE_UNAUTHORIZED",
    );
  });

  it("revoga aparelho ativo e token pendente ao excluir o policial", async () => {
    const actor = await user("delete");
    const created = await officer(actor.id);
    const generated = await generateFieldOfficerPairingService(
      created.id,
      {},
      actor.id,
      undefined,
      db,
    );
    await redeemPairingService(
      { token: generated.token, platform: "android" },
      undefined,
      db,
    );
    const pendingPlain = stamp("pending");
    await db.fieldOfficerPairingToken.create({
      data: {
        fieldOfficerId: created.id,
        tokenHash: hashToken(pendingPlain),
        expiresAt: new Date(Date.now() + 60_000),
        status: "PENDING",
      },
    });

    await deleteFieldOfficerService(created.id, actor.id, undefined, db);

    const device = await db.fieldOfficerDevice.findFirst({
      where: { fieldOfficerId: created.id },
    });
    const pending = await db.fieldOfficerPairingToken.findFirst({
      where: { tokenHash: hashToken(pendingPlain) },
    });
    const redeemedToken = await db.fieldOfficerPairingToken.findFirst({
      where: { tokenHash: hashToken(generated.token) },
    });
    assert.equal(device?.status, "REVOKED");
    assert.equal(pending?.status, "REVOKED");
    assert.equal(redeemedToken?.status, "REDEEMED");
  });
});
