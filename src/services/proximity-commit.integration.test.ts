import "dotenv/config";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool, type Client } from "pg";
import pg from "pg";

import { PrismaClient } from "@/generated/prisma/client";
import { commitLockedProximity } from "@/services/proximity-commit";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL ausente");

function openClient() {
  const pool = new Pool({ connectionString: url, max: 1 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return { pool, prisma };
}

const left = openClient();
const right = openClient();
const createdOrderIds: string[] = [];

async function fixture(label: string) {
  const stamp = `${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const user = await left.prisma.user.create({
    data: { name: stamp, email: `${stamp}@example.com` },
  });
  const victim = await left.prisma.victim.create({
    data: { fullName: stamp, createdById: user.id },
  });
  const inmate = await left.prisma.inmate.create({
    data: {
      fullName: stamp,
      externalInmateId: stamp,
      createdById: user.id,
    },
  });
  const now = Date.now();
  const order = await left.prisma.protectionOrder.create({
    data: {
      victimId: victim.id,
      inmateId: inmate.id,
      radiusMeters: 300,
      watchRadiusMeters: 1000,
      status: "ACTIVE",
      isSimulation: true,
      geofenceState: "SAFE",
      pendingCount: 0,
      lastDistanceM: 800,
      lastGpsAt: new Date(now - 40_000),
      lookupStatus: "OK",
      createdById: user.id,
    },
  });
  createdOrderIds.push(order.id);
  return { order, now };
}

function fix(input: {
  orderId: string;
  recordedAt: Date;
  distanceMeters: number;
  checkedAt: Date;
}) {
  return {
    orderId: input.orderId,
    checkedAt: input.checkedAt,
    recordedAt: input.recordedAt,
    latitude: -16.68,
    longitude: -49.26,
    accuracyMeters: 20,
    previousClock: null,
    nextClock: null,
    isSimulation: true,
    source: "APP",
    lookup: {
      kind: "ok" as const,
      distanceMeters: input.distanceMeters,
      inmateLatitude: -16.67,
      inmateLongitude: -49.25,
      externalTimestamp: input.recordedAt,
    },
  };
}

async function snapshot(orderId: string) {
  const order = await left.prisma.protectionOrder.findUniqueOrThrow({
    where: { id: orderId },
  });
  const alerts = await left.prisma.alert.findMany({
    where: { protectionOrderId: orderId },
    orderBy: { openedAt: "asc" },
  });
  return { order, alerts };
}

after(async () => {
  if (createdOrderIds.length > 0) {
    await left.prisma.alert.deleteMany({
      where: { protectionOrderId: { in: createdOrderIds } },
    });
    await left.prisma.victimLocation.deleteMany({
      where: { protectionOrderId: { in: createdOrderIds } },
    });
    const orders = await left.prisma.protectionOrder.findMany({
      where: { id: { in: createdOrderIds } },
      select: { id: true, victimId: true, inmateId: true, createdById: true },
    });
    await left.prisma.protectionOrder.deleteMany({
      where: { id: { in: createdOrderIds } },
    });
    await left.prisma.inmate.deleteMany({
      where: { id: { in: orders.map((order) => order.inmateId) } },
    });
    await left.prisma.victim.deleteMany({
      where: { id: { in: orders.map((order) => order.victimId) } },
    });
    await left.prisma.user.deleteMany({
      where: { id: { in: orders.map((order) => order.createdById) } },
    });
  }
  await left.prisma.$disconnect();
  await right.prisma.$disconnect();
  await left.pool.end();
  await right.pool.end();
});

describe("concorrência da cerca no PostgreSQL", () => {
  it("posição rejeitada por horário não altera GPS, distância, cerca nem ocorrência", async () => {
    const { order, now } = await fixture("rejeitada");
    const lastGpsAt = new Date(now - 10 * 60_000);
    await left.prisma.protectionOrder.update({
      where: { id: order.id },
      data: { lastGpsAt, geofenceState: "SAFE", lastDistanceM: 800 },
    });
    const alert = await left.prisma.alert.create({
      data: {
        protectionOrderId: order.id,
        status: "OPEN",
        triggerDistanceM: 100,
        lastDistanceM: 100,
        inmateLatitude: -16.67,
        inmateLongitude: -49.25,
        victimLatitude: -16.68,
        victimLongitude: -49.26,
      },
    });
    const recordedAt = new Date(now - 3 * 60_000);
    const result = await commitLockedProximity(
      {
        ...fix({
          orderId: order.id,
          recordedAt,
          distanceMeters: 40,
          checkedAt: new Date(now),
        }),
        lookup: { kind: "prechecked" },
        deviceTime: new Date(recordedAt.getTime() + 1_000),
        fixAgeMs: 1_000,
        fixAgeUncertaintyMs: 100,
        fixAgeBasis: "monotonic",
        previousClock: {
          offsetMs: 4 * 60_000,
          uncertaintyMs: 1_000,
          observedAt: new Date(now),
        },
      },
      left.prisma,
    );

    assert.equal(result.action, "contact");
    assert.equal(result.problem, "old_fix");
    assert.equal(result.locationGap, "CLOCK_SKEW");
    const stored = await snapshot(order.id);
    assert.equal(stored.order.geofenceState, "SAFE");
    assert.equal(stored.order.lastDistanceM, 800);
    assert.equal(stored.order.lastGpsAt?.toISOString(), lastGpsAt.toISOString());
    assert.equal(stored.alerts.length, 1);
    assert.equal(stored.alerts[0]?.id, alert.id);
    assert.equal(stored.alerts[0]?.status, "OPEN");
    const points = await left.prisma.victimLocation.count({
      where: { protectionOrderId: order.id },
    });
    assert.equal(points, 0);
    console.log(
      `[concorrência] rejeitada ação=${result.action} estado=${stored.order.geofenceState} distância=${stored.order.lastDistanceM} gps=${stored.order.lastGpsAt?.toISOString()} alerta=${stored.alerts[0]?.status}`,
    );
  });

  it("usa duas conexões distintas", async () => {
    const [a, b] = await Promise.all([
      left.prisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
      right.prisma.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
    ]);
    assert.notEqual(a[0]?.pid, b[0]?.pid);
    console.log(`[concorrência] pids ${a[0]?.pid} e ${b[0]?.pid}`);
  });

  it("não deixa a posição antiga vencer a mais nova nem resolver a ocorrência", async () => {
    const { order, now } = await fixture("paralelo");
    const checkedAt = new Date(now);
    const newerAt = new Date(now - 5_000);
    const olderAt = new Date(now - 20_000);

    const [newer, older] = await Promise.all([
      commitLockedProximity(
        fix({
          orderId: order.id,
          recordedAt: newerAt,
          distanceMeters: 100,
          checkedAt,
        }),
        left.prisma,
      ),
      commitLockedProximity(
        fix({
          orderId: order.id,
          recordedAt: olderAt,
          distanceMeters: 400,
          checkedAt,
        }),
        right.prisma,
      ),
    ]);

    const actions = [newer.action, older.action].sort();
    assert.deepEqual(actions, ["applied", "superseded"]);
    const stored = await snapshot(order.id);
    assert.equal(stored.order.geofenceState, "VIOLATING");
    assert.equal(stored.order.lastDistanceM, 100);
    assert.equal(stored.order.lastGpsAt?.toISOString(), newerAt.toISOString());
    assert.equal(stored.alerts.length, 1);
    assert.equal(stored.alerts[0]?.status, "OPEN");
    console.log(
      `[concorrência] paralelo newer=${newer.action} older=${older.action} estado=${stored.order.geofenceState} distância=${stored.order.lastDistanceM} alerta=${stored.alerts[0]?.status}`,
    );
  });

  it("relê a cerca depois do bloqueio e preserva a ocorrência mais nova", async () => {
    const { order, now } = await fixture("bloqueio");
    const newerAt = new Date(now - 5_000);
    const olderAt = new Date(now - 20_000);
    const holder = new pg.Client({ connectionString: url });
    await holder.connect();
    let pending: Promise<Awaited<ReturnType<typeof commitLockedProximity>>> | null =
      null;
    try {
      await holder.query("BEGIN");
      await holder.query("SET TIME ZONE 'UTC'");
      await holder.query(
        `SELECT id FROM "protection_order" WHERE id = $1 FOR UPDATE`,
        [order.id],
      );
      pending = commitLockedProximity(
        fix({
          orderId: order.id,
          recordedAt: olderAt,
          distanceMeters: 400,
          checkedAt: new Date(now),
        }),
        right.prisma,
      );
      const waiting = await waitForLock(holder, order.id);
      assert.equal(waiting, true);
      await holder.query(
        `UPDATE "protection_order"
         SET "geofenceState" = 'VIOLATING',
             "pendingCount" = 1,
             "lastDistanceM" = 80,
             "lastGpsAt" = $2::timestamptz,
             "lookupStatus" = 'OK'
         WHERE id = $1`,
        [order.id, newerAt.toISOString()],
      );
      await holder.query(
        `INSERT INTO alert (
           id, "publicId", "protectionOrderId", status,
           "triggerDistanceM", "lastDistanceM",
           "inmateLatitude", "inmateLongitude",
           "victimLatitude", "victimLongitude",
           "createdAt", "updatedAt"
         ) VALUES (
           $1, $2, $3, 'OPEN', 80, 80, -16.67, -49.25, -16.68, -49.26, NOW(), NOW()
         )`,
        [`alert-${order.id}`, `public-${order.id}`, order.id],
      );
      await holder.query("COMMIT");
      const result = await pending;
      pending = null;
      assert.equal(result.action, "superseded");
      const stored = await snapshot(order.id);
      assert.equal(stored.order.geofenceState, "VIOLATING");
      assert.equal(stored.order.lastDistanceM, 80);
      assert.equal(stored.order.lastGpsAt?.toISOString(), newerAt.toISOString());
      assert.equal(stored.alerts.length, 1);
      assert.equal(stored.alerts[0]?.status, "OPEN");
      console.log(
        `[concorrência] bloqueio ação=${result.action} estado=${stored.order.geofenceState} distância=${stored.order.lastDistanceM} gps=${stored.order.lastGpsAt?.toISOString()} alerta=${stored.alerts[0]?.status}`,
      );
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
      if (pending) await pending.catch(() => undefined);
    }
  });

  it("desfaz posição e ocorrência quando a transação falha", async () => {
    const { order } = await fixture("rollback");
    const before = await snapshot(order.id);
    await left.prisma.$executeRawUnsafe(
      `ALTER TABLE alert ADD CONSTRAINT alert_reject_sentinel CHECK ("lastDistanceM" <> -1)`,
    );
    try {
      await assert.rejects(() =>
        commitLockedProximity(
          fix({
            orderId: order.id,
            recordedAt: new Date(),
            distanceMeters: -1,
            checkedAt: new Date(),
          }),
          right.prisma,
        ),
      );
      const stored = await snapshot(order.id);
      assert.equal(stored.order.geofenceState, before.order.geofenceState);
      assert.equal(stored.order.lastDistanceM, before.order.lastDistanceM);
      assert.equal(
        stored.order.lastGpsAt?.toISOString(),
        before.order.lastGpsAt?.toISOString(),
      );
      assert.equal(stored.alerts.length, 0);
      const points = await left.prisma.victimLocation.count({
        where: { protectionOrderId: order.id },
      });
      assert.equal(points, 0);
      console.log(
        `[concorrência] rollback estado=${stored.order.geofenceState} distância=${stored.order.lastDistanceM} alertas=${stored.alerts.length}`,
      );
    } finally {
      await left.prisma.$executeRawUnsafe(
        `ALTER TABLE alert DROP CONSTRAINT IF EXISTS alert_reject_sentinel`,
      );
    }
  });
});

async function waitForLock(holder: Client, _orderId: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const rows = await holder.query(
      `SELECT pid, wait_event, left(query, 160) AS query
       FROM pg_stat_activity
       WHERE pid <> pg_backend_pid()
         AND wait_event_type = 'Lock'`,
    );
    if (rows.rowCount && rows.rowCount > 0) return true;
    if (attempt === 39) {
      const activity = await holder.query(
        `SELECT pid, state, wait_event_type, wait_event, left(query, 180) AS query
         FROM pg_stat_activity
         WHERE pid <> pg_backend_pid()`,
      );
      console.log("[concorrência] sessões", activity.rows);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}
