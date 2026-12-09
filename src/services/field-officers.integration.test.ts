import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

import { PrismaClient } from "@/generated/prisma/client";
import { NotFoundError } from "@/lib/errors";
import { assertFieldOfficerTestDatabase } from "@/services/field-officer-test-database";
import {
  createFieldOfficerService,
  deleteFieldOfficerService,
  updateFieldOfficerService,
} from "@/services/field-officers";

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

async function rejectAudit(action: string) {
  await db.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION field_officer_test_reject_audit()
    RETURNS trigger AS $fn$
    BEGIN
      IF NEW.action::text = '${action}' THEN
        RAISE EXCEPTION 'auditoria recusada';
      END IF;
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql
  `);
  await db.$executeRawUnsafe(`
    CREATE TRIGGER field_officer_test_reject_audit
    BEFORE INSERT ON audit_log
    FOR EACH ROW
    EXECUTE FUNCTION field_officer_test_reject_audit()
  `);
}

async function clearAuditRejection() {
  await db.$executeRawUnsafe(
    `DROP TRIGGER IF EXISTS field_officer_test_reject_audit ON audit_log`,
  );
  await db.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS field_officer_test_reject_audit()`,
  );
}

async function officer(actorId: string, fullName = "Ana Souza") {
  return createFieldOfficerService(
    { fullName, phone: "62999999999", corps: "PENAL", radiusMeters: 500 },
    actorId,
    undefined,
    db,
  );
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
      await db.auditLog.deleteMany({
        where: { entityId: { in: officerIds } },
      });
      await db.fieldOfficer.deleteMany({
        where: { id: { in: officerIds } },
      });
    }
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await db.$disconnect();
  await pool.end();
});

describe("policial em campo no Postgres de teste", () => {
  it("grava o policial e a auditoria na mesma transação", async () => {
    const actor = await user("create");
    const created = await officer(actor.id);

    const stored = await db.fieldOfficer.findUnique({ where: { id: created.id } });
    const audit = await db.auditLog.findFirst({
      where: { entityId: created.id, action: "FIELD_OFFICER_CREATED" },
    });

    assert.equal(stored?.fullName, "Ana Souza");
    assert.equal(stored?.removedAt, null);
    assert.equal(audit?.actorUserId, actor.id);
  });

  it("grava a edição e a auditoria na mesma transação", async () => {
    const actor = await user("update");
    const created = await officer(actor.id);

    const updated = await updateFieldOfficerService(
      created.id,
      { fullName: "Ana Lima", radiusMeters: 800, phone: undefined },
      actor.id,
      undefined,
      db,
    );
    const audit = await db.auditLog.findFirst({
      where: { entityId: created.id, action: "FIELD_OFFICER_UPDATED" },
    });

    assert.equal(updated.fullName, "Ana Lima");
    assert.equal(updated.radiusMeters, 800);
    assert.ok(audit);
  });

  it("remove, revoga aparelho ativo e token pendente, e audita", async () => {
    const actor = await user("delete");
    const created = await officer(actor.id);
    const active = await db.fieldOfficerDevice.create({
      data: {
        fieldOfficerId: created.id,
        platform: "android",
        deviceTokenHash: stamp("device"),
        status: "ACTIVE",
      },
    });
    const pending = await db.fieldOfficerPairingToken.create({
      data: {
        fieldOfficerId: created.id,
        tokenHash: stamp("token"),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const redeemed = await db.fieldOfficerPairingToken.create({
      data: {
        fieldOfficerId: created.id,
        tokenHash: stamp("used"),
        status: "REDEEMED",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await deleteFieldOfficerService(created.id, actor.id, undefined, db);

    const stored = await db.fieldOfficer.findUnique({ where: { id: created.id } });
    const device = await db.fieldOfficerDevice.findUnique({ where: { id: active.id } });
    const pendingToken = await db.fieldOfficerPairingToken.findUnique({
      where: { id: pending.id },
    });
    const usedToken = await db.fieldOfficerPairingToken.findUnique({
      where: { id: redeemed.id },
    });
    const audit = await db.auditLog.findFirst({
      where: { entityId: created.id, action: "FIELD_OFFICER_REMOVED" },
    });

    assert.ok(stored?.removedAt);
    assert.equal(device?.status, "REVOKED");
    assert.equal(pendingToken?.status, "REVOKED");
    assert.equal(usedToken?.status, "REDEEMED");
    assert.ok(audit);
  });

  it("desfaz a criação quando a auditoria falha", async () => {
    const actor = await user("rollback-create");
    await rejectAudit("FIELD_OFFICER_CREATED");
    try {
      await assert.rejects(() => officer(actor.id, "Bruno Costa"));
      const stored = await db.fieldOfficer.findFirst({
        where: { createdById: actor.id, fullName: "Bruno Costa" },
      });
      assert.equal(stored, null);
    } finally {
      await clearAuditRejection();
    }
  });

  it("desfaz a remoção quando a auditoria falha", async () => {
    const actor = await user("rollback-delete");
    const created = await officer(actor.id, "Carla Dias");
    const device = await db.fieldOfficerDevice.create({
      data: {
        fieldOfficerId: created.id,
        platform: "android",
        deviceTokenHash: stamp("device"),
        status: "ACTIVE",
      },
    });
    const token = await db.fieldOfficerPairingToken.create({
      data: {
        fieldOfficerId: created.id,
        tokenHash: stamp("token"),
        status: "PENDING",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await rejectAudit("FIELD_OFFICER_REMOVED");
    try {
      await assert.rejects(() =>
        deleteFieldOfficerService(created.id, actor.id, undefined, db),
      );
      const stored = await db.fieldOfficer.findUnique({ where: { id: created.id } });
      const storedDevice = await db.fieldOfficerDevice.findUnique({
        where: { id: device.id },
      });
      const storedToken = await db.fieldOfficerPairingToken.findUnique({
        where: { id: token.id },
      });
      assert.equal(stored?.removedAt, null);
      assert.equal(storedDevice?.status, "ACTIVE");
      assert.equal(storedToken?.status, "PENDING");
    } finally {
      await clearAuditRejection();
    }
  });

  it("não conclui a edição se a remoção acontecer antes", async () => {
    const actor = await user("race");
    const created = await officer(actor.id, "Diego Alves");
    const holder = new Pool({ connectionString: url, max: 1 });
    const lock = await holder.connect();

    try {
      await lock.query("BEGIN");
      await lock.query(`SELECT id FROM field_officer WHERE id = $1 FOR UPDATE`, [
        created.id,
      ]);
      const pending = updateFieldOfficerService(
        created.id,
        { fullName: "Diego Alterado", phone: undefined },
        actor.id,
        undefined,
        db,
      );
      await lock.query(
        `UPDATE field_officer SET "removedAt" = now() WHERE id = $1`,
        [created.id],
      );
      await lock.query("COMMIT");

      await assert.rejects(pending, NotFoundError);
      const stored = await db.fieldOfficer.findUnique({ where: { id: created.id } });
      assert.equal(stored?.fullName, "Diego Alves");
      assert.ok(stored?.removedAt);
      const audit = await db.auditLog.count({
        where: { entityId: created.id, action: "FIELD_OFFICER_UPDATED" },
      });
      assert.equal(audit, 0);
    } finally {
      await lock.query("ROLLBACK").catch(() => undefined);
      lock.release();
      await holder.end();
    }
  });
});
