import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

import { PrismaClient } from "@/generated/prisma/client";
import { assertFieldOfficerTestDatabase } from "@/services/field-officer-test-database";
import { NotFoundError } from "@/lib/errors";
import {
  listFieldOccurrences,
  readFieldOccurrenceMap,
} from "@/services/field-occurrences";
import { generateFieldOfficerPairingService } from "@/services/field-officer-pairing";
import { recordFieldOfficerLocation } from "@/services/field-officer-location";
import { createFieldOfficerService } from "@/services/field-officers";
import {
  computeFieldRoute,
  releaseFieldRoute,
  type GoogleRoutesCaller,
} from "@/services/field-route";
import { encodePolyline } from "@/services/field-route-policy";
import { redeemPairingService } from "@/services/pairing";

const url = assertFieldOfficerTestDatabase(
  process.env.FIELD_OFFICER_TEST_DATABASE_URL,
);

const pool = new Pool({ connectionString: url, max: 4 });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
const createdUserIds: string[] = [];
const calls: Array<{ fieldMask: string; body: unknown }> = [];

function stamp(label: string) {
  return `${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const google: GoogleRoutesCaller = async (input) => {
  calls.push(input);
  const encoded = encodePolyline([
    { latitude: 0, longitude: 0 },
    { latitude: 0.001, longitude: 0 },
  ]);
  return {
    status: 200,
    body: {
      routes: [
        {
          distanceMeters: 1500,
          duration: "240s",
          polyline: { encodedPolyline: encoded },
        },
      ],
    },
    latencyMs: 5,
  };
};

async function actor(label: string) {
  const name = stamp(label);
  const created = await db.user.create({
    data: { name, email: `${name}@field-officer-test.local` },
  });
  createdUserIds.push(created.id);
  return created;
}

async function paired(userId: string, fullName: string) {
  const officer = await createFieldOfficerService(
    { fullName, phone: undefined, corps: "PENAL", radiusMeters: 8000 },
    userId,
    undefined,
    db,
  );
  const generated = await generateFieldOfficerPairingService(
    officer.id,
    {},
    userId,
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
    { latitude: 0, longitude: 0, accuracyMeters: 20, recordedAt: new Date() },
    db,
  );
  return { officerId: officer.id, deviceToken: redeemed.deviceToken };
}

async function violation(input: {
  createdById: string;
  latitude: number;
  inmateHere: boolean;
}) {
  const victim = await db.victim.create({
    data: { fullName: "Vítima Teste", createdById: input.createdById },
  });
  const inmate = await db.inmate.create({
    data: {
      fullName: "Preso Teste",
      externalInmateId: stamp("inmate"),
      createdById: input.createdById,
    },
  });
  const created = await db.protectionOrder.create({
    data: {
      victimId: victim.id,
      inmateId: inmate.id,
      radiusMeters: 500,
      status: "ACTIVE",
      geofenceState: "VIOLATING",
      lookupStatus: "OK",
      lastContactAt: new Date(),
      lastGpsAt: new Date(),
      lastInmateLatitude: input.inmateHere ? input.latitude + 0.0003 : null,
      lastInmateLongitude: input.inmateHere ? 0 : null,
      lastInmateAt: input.inmateHere ? new Date() : null,
      createdById: input.createdById,
    },
  });
  await db.device.create({
    data: {
      protectionOrderId: created.id,
      platform: "android",
      deviceTokenHash: stamp("device"),
      status: "ACTIVE",
      backgroundEnabled: true,
      lastSeenAt: new Date(),
    },
  });
  await db.victimLocation.create({
    data: {
      protectionOrderId: created.id,
      latitude: input.latitude,
      longitude: 0,
      accuracyMeters: 10,
      recordedAt: new Date(),
    },
  });
  return created.publicId;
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
      await db.auditLog.deleteMany({ where: { entityId: { in: officerIds } } });
      await db.fieldOfficer.deleteMany({ where: { id: { in: officerIds } } });
    }
    if (orderIds.length > 0) {
      await db.victimLocation.deleteMany({
        where: { protectionOrderId: { in: orderIds } },
      });
      await db.device.deleteMany({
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

describe("rota do policial no Postgres de teste", () => {
  it("cobra uma consulta por policial e preserva o mapa quando o destino não cabe", async () => {
    const user = await actor("route");
    const first = await paired(user.id, "Paulo Lima");
    const second = await paired(user.id, "Rui Costa");
    const near = await violation({
      createdById: user.id,
      latitude: 0,
      inmateHere: true,
    });
    const far = await violation({
      createdById: user.id,
      latitude: 5,
      inmateHere: false,
    });

    const outside = await computeFieldRoute(
      first.deviceToken,
      { publicId: far, destination: "victim" },
      db,
      google,
    );
    assert.equal(outside.available, false);
    if (!outside.available) assert.equal(outside.reason, "outside");
    assert.equal(calls.length, 0);
    const stillThere = await readFieldOccurrenceMap(first.deviceToken, near, db);
    assert.equal(stillThere.officer?.latitude, 0);
    assert.equal(stillThere.occurrence.victim?.latitude, 0);

    const [firstTry, secondTry] = await Promise.all([
      computeFieldRoute(first.deviceToken, { publicId: near, destination: "victim" }, db, google),
      computeFieldRoute(first.deviceToken, { publicId: near, destination: "victim" }, db, google),
    ]);
    assert.equal(calls.length, 1);
    assert.equal(firstTry.available || secondTry.available, true);
    const drawn = firstTry.available ? firstTry : secondTry;
    if (!drawn.available) assert.fail("linha ausente");
    assert.equal(drawn.distanceMeters, 1500);
    assert.equal(drawn.durationSeconds, 240);
    assert.equal(drawn.points.length >= 2, true);
    const sent = JSON.stringify(calls[0]);
    assert.equal(calls[0].fieldMask, "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline");
    assert.equal(sent.includes("fullName"), false);
    assert.equal(sent.includes("Vítima"), false);

    const switched = await computeFieldRoute(
      first.deviceToken,
      { publicId: near, destination: "inmate" },
      db,
      google,
    );
    assert.equal(switched.available, true);
    if (switched.available) assert.equal(switched.started, false);
    assert.equal(calls.length, 2);
    const calculatedOnly = await db.fieldOfficer.findFirst({
      where: { id: first.officerId },
      select: { routeStartedAt: true, routeSuccessAt: true },
    });
    assert.equal(calculatedOnly?.routeStartedAt, null);
    assert.ok(calculatedOnly?.routeSuccessAt);
    const started = await computeFieldRoute(
      first.deviceToken,
      { publicId: near, destination: "inmate", commit: true },
      db,
      google,
    );
    assert.equal(started.available, true);
    if (started.available) assert.equal(started.started, true);
    assert.equal(calls.length, 2);
    const confirmed = await db.fieldOfficer.findFirst({
      where: { id: first.officerId },
      select: { routeStartedAt: true },
    });
    assert.ok(confirmed?.routeStartedAt);

    const otherOfficer = await computeFieldRoute(
      second.deviceToken,
      { publicId: near, destination: "victim" },
      db,
      google,
    );
    assert.equal(otherOfficer.available, true);
    assert.equal(calls.length, 3);

    await db.$executeRaw`
      UPDATE field_officer
      SET "routeSuccessAt" = now() - interval '2 minutes',
          "routeSlotAt" = now() - interval '2 minutes'
      WHERE id = ${first.officerId}
    `;
    const aged = await computeFieldRoute(
      first.deviceToken,
      { publicId: near, destination: "inmate" },
      db,
      google,
    );
    assert.equal(aged.available, true);
    assert.equal(calls.length, 3);

    await recordFieldOfficerLocation(
      first.deviceToken,
      { latitude: 0.002, longitude: 0, accuracyMeters: 20, recordedAt: new Date() },
      db,
    );
    const moved = await computeFieldRoute(
      first.deviceToken,
      { publicId: near, destination: "inmate" },
      db,
      google,
    );
    assert.equal(moved.available, true);
    assert.equal(calls.length, 4);

    await db.protectionOrder.update({
      where: { publicId: near },
      data: {
        geofenceState: "SAFE",
        lastInmateLatitude: 1,
        lastInmateLongitude: 0,
      },
    });
    const listed = await listFieldOccurrences(first.deviceToken, db);
    assert.equal(
      listed.occurrences.some((item) => item.publicId === near),
      false,
    );
    await assert.rejects(
      () => readFieldOccurrenceMap(second.deviceToken, near, db),
      NotFoundError,
    );
    const kept = await readFieldOccurrenceMap(first.deviceToken, near, db);
    assert.equal(kept.occurrence.violation, "left");
    assert.equal(kept.occurrence.pursuit, true);
    assert.equal(kept.occurrence.aggressor?.latitude, 1);
    assert.equal(kept.occurrence.aggressor?.inside, false);
    const victimAfter = await computeFieldRoute(
      first.deviceToken,
      { publicId: near, destination: "victim" },
      db,
      google,
    );
    assert.equal(victimAfter.available, false);
    if (!victimAfter.available) assert.equal(victimAfter.reason, "outside");
    assert.equal(calls.length, 4);
    await db.$executeRaw`
      UPDATE field_officer
      SET "routeSlotAt" = now() - interval '20 seconds'
      WHERE id = ${first.officerId}
    `;
    const chased = await computeFieldRoute(
      first.deviceToken,
      { publicId: near, destination: "inmate" },
      db,
      google,
    );
    assert.equal(chased.available, true);
    assert.equal(calls.length, 5);
    await releaseFieldRoute(first.deviceToken, "saiu", db);
    await assert.rejects(
      () => readFieldOccurrenceMap(first.deviceToken, near, db),
      NotFoundError,
    );

    const audits = await db.auditLog.findMany({
      where: { entityId: first.officerId, action: "FIELD_OFFICER_ROUTE" },
    });
    assert.equal(audits.length > 0, true);
    for (const audit of audits) {
      const text = JSON.stringify(audit.metadata);
      assert.equal(text.includes("latitude"), false);
      assert.equal(text.includes("longitude"), false);
    }
  });

  it("falha do Google não apaga a ocorrência do mapa", async () => {
    const user = await actor("fail");
    const officer = await paired(user.id, "Ivo Nunes");
    const near = await violation({
      createdById: user.id,
      latitude: 0,
      inmateHere: true,
    });
    const before = calls.length;
    const failing: GoogleRoutesCaller = async () => {
      calls.push({ fieldMask: "unused", body: {} });
      return { status: 500, body: { error: { message: "falhou" } }, latencyMs: 4 };
    };
    const result = await computeFieldRoute(
      officer.deviceToken,
      { publicId: near, destination: "victim" },
      db,
      failing,
    );
    assert.equal(result.available, false);
    if (!result.available) assert.equal(result.reason, "unavailable");
    const map = await readFieldOccurrenceMap(officer.deviceToken, near, db);
    assert.equal(map.occurrence.included, true);
    assert.equal(map.occurrence.victim?.latitude, 0);
    assert.equal(map.officer?.latitude, 0);
    const retried = await computeFieldRoute(
      officer.deviceToken,
      { publicId: near, destination: "victim" },
      db,
      google,
    );
    assert.equal(retried.available, true);
    assert.equal(calls.length, before + 2);
  });
});
