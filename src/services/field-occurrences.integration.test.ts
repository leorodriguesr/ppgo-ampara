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

async function actor(label: string) {
  const name = stamp(label);
  const created = await db.user.create({
    data: { name, email: `${name}@field-officer-test.local` },
  });
  createdUserIds.push(created.id);
  return created;
}

async function order(input: {
  createdById: string;
  geofenceState: "VIOLATING" | "SAFE";
  lookupStatus: "OK" | "FAILED";
  lastGpsAt: Date;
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
      geofenceState: input.geofenceState,
      lookupStatus: input.lookupStatus,
      lastContactAt: new Date(),
      lastGpsAt: input.lastGpsAt,
      lastInmateLatitude: input.inmateHere ? 0 : null,
      lastInmateLongitude: input.inmateHere ? 0 : null,
      lastInmateAt: input.inmateHere ? new Date() : null,
      createdById: input.createdById,
      judicialRef: stamp("proc"),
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
      latitude: 0,
      longitude: 0,
      accuracyMeters: 10,
      recordedAt: input.lastGpsAt,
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

describe("ocorrências no raio no Postgres de teste", () => {
  it("inclui vítima ou agressor válido e deixa a zona de observação de fora", async () => {
    const user = await actor("occ");
    const officer = await createFieldOfficerService(
      { fullName: "Paulo Lima", phone: undefined, radiusMeters: 500 },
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
      {
        latitude: 0,
        longitude: 0,
        accuracyMeters: 20,
        recordedAt: new Date(),
      },
      db,
    );

    const victimOnly = await order({
      createdById: user.id,
      geofenceState: "VIOLATING",
      lookupStatus: "FAILED",
      lastGpsAt: new Date(),
      inmateHere: false,
    });
    const aggressorOnly = await order({
      createdById: user.id,
      geofenceState: "VIOLATING",
      lookupStatus: "OK",
      lastGpsAt: new Date(Date.now() - 3 * 60 * 1000),
      inmateHere: true,
    });
    const watch = await order({
      createdById: user.id,
      geofenceState: "SAFE",
      lookupStatus: "OK",
      lastGpsAt: new Date(),
      inmateHere: true,
    });

    const listed = await listFieldOccurrences(redeemed.deviceToken, db);
    const ids = listed.occurrences.map((item) => item.publicId);
    assert.equal(listed.current, true);
    assert.equal(ids.includes(victimOnly), true);
    assert.equal(ids.includes(aggressorOnly), true);
    assert.equal(ids.includes(watch), false);
    assert.equal(
      listed.occurrences.find((item) => item.publicId === victimOnly)?.includedBy,
      "victim",
    );
    assert.equal(
      listed.occurrences.find((item) => item.publicId === aggressorOnly)
        ?.includedBy,
      "aggressor",
    );

    const detail = await readFieldOccurrenceMap(redeemed.deviceToken, victimOnly, db);
    assert.equal(detail.officer?.current, true);
    assert.equal(detail.officer?.latitude, 0);
    assert.equal(detail.occurrence.victim?.current, true);
    assert.equal(detail.occurrence.victim?.latitude, 0);
    assert.equal(detail.occurrence.aggressor, null);
    assert.equal(detail.occurrence.included, true);
    await assert.rejects(
      () => readFieldOccurrenceMap(redeemed.deviceToken, watch, db),
      NotFoundError,
    );

    await recordFieldOfficerLocation(
      redeemed.deviceToken,
      {
        latitude: 0,
        longitude: 0,
        accuracyMeters: 20,
        recordedAt: new Date(Date.now() - 3 * 60 * 1000),
      },
      db,
    );
    const stale = await listFieldOccurrences(redeemed.deviceToken, db);
    assert.equal(stale.current, false);
    assert.equal(stale.occurrences.length, 0);
    const staleMap = await readFieldOccurrenceMap(
      redeemed.deviceToken,
      victimOnly,
      db,
    );
    assert.equal(staleMap.officer?.current, false);
    assert.equal(staleMap.officer?.latitude, 0);
    assert.equal(staleMap.occurrence.included, false);
    assert.equal(staleMap.occurrence.victim?.latitude, 0);
  });
});
