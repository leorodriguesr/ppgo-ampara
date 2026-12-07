import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INMATE_FIX_WINDOW_MS } from "@/services/inmate-fix";
import { placeOperationalInmate } from "@/services/operations";
import type { OperationsTrack } from "@/types/operations";

const now = new Date("2026-12-07T18:00:00.000Z");

function track(): OperationsTrack {
  return {
    orderId: "order-1",
    publicId: "pub-1",
    judicialRef: "123",
    radiusMeters: 500,
    watchRadiusMeters: 1000,
    geofenceState: "VIOLATING",
    zone: "violation",
    lastDistanceM: 80,
    lastCheckAt: "2026-12-07T17:59:00.000Z",
    lastContactAt: "2026-12-07T17:59:00.000Z",
    lastGpsAt: "2026-12-07T17:59:00.000Z",
    lookupStatus: "OK",
    signal: "ok",
    locationGap: "NONE",
    distanceFresh: true,
    victim: {
      name: "Ana",
      phone: null,
      location: {
        latitude: 1,
        longitude: 1,
        recordedAt: "2026-12-07T17:59:00.000Z",
      },
    },
    inmate: {
      name: "Bruno",
      phone: null,
      location: {
        latitude: 9,
        longitude: 9,
        recordedAt: "2026-12-07T17:00:00.000Z",
      },
    },
    alertId: "alert-1",
  };
}

function at(msAgo: number) {
  return new Date(now.getTime() - msAgo);
}

function place(
  input: Partial<Parameters<typeof placeOperationalInmate>[1]> & {
    inmateRouteActive: boolean;
  },
) {
  return placeOperationalInmate(track(), {
    now,
    lookupStatus: "OK",
    latitude: 1.1,
    longitude: 1.1,
    recordedAt: at(20_000),
    officerFix: {
      latitude: 2.2,
      longitude: 2.2,
      recordedAt: at(10_000),
    },
    ...input,
  });
}

function sameCase(placed: OperationsTrack, source: OperationsTrack) {
  assert.equal(placed.lastDistanceM, source.lastDistanceM);
  assert.equal(placed.zone, source.zone);
  assert.equal(placed.geofenceState, source.geofenceState);
  assert.equal(placed.distanceFresh, source.distanceFresh);
  assert.equal(placed.lookupStatus, source.lookupStatus);
  assert.equal(placed.alertId, source.alertId);
  assert.equal(placed.radiusMeters, source.radiusMeters);
  assert.equal(placed.watchRadiusMeters, source.watchRadiusMeters);
}

describe("marcador do agressor no painel", () => {
  it("sem rota ativa ignora o ponto do policial", () => {
    const source = track();
    const placed = place({ inmateRouteActive: false });
    sameCase(placed, source);
    assert.equal(placed.inmate.location?.latitude, 1.1);
  });

  it("com rota ativa a vítima mais recente prevalece", () => {
    const placed = place({
      inmateRouteActive: true,
      recordedAt: at(5_000),
      officerFix: {
        latitude: 2.2,
        longitude: 2.2,
        recordedAt: at(15_000),
      },
    });
    assert.equal(placed.inmate.location?.latitude, 1.1);
    sameCase(placed, track());
  });

  it("com rota ativa o policial mais recente prevalece", () => {
    const placed = place({ inmateRouteActive: true });
    assert.equal(placed.inmate.location?.latitude, 2.2);
    sameCase(placed, track());
  });

  it("fora da janela da vítima usa o policial válido", () => {
    const source = track();
    const placed = place({
      inmateRouteActive: true,
      lookupStatus: "OUT_OF_WINDOW",
    });
    assert.equal(placed.inmate.location?.latitude, 2.2);
    assert.equal(placed.lookupStatus, source.lookupStatus);
    assert.equal(placed.distanceFresh, source.distanceFresh);
    assert.equal(placed.zone, source.zone);
    assert.equal(placed.geofenceState, source.geofenceState);
    assert.equal(placed.lastDistanceM, source.lastDistanceM);
  });

  it("ponto do policial além de 90 segundos deixa de ser atual", () => {
    const placed = place({
      inmateRouteActive: true,
      lookupStatus: "OUT_OF_WINDOW",
      officerFix: {
        latitude: 2.2,
        longitude: 2.2,
        recordedAt: at(INMATE_FIX_WINDOW_MS + 1),
      },
    });
    assert.equal(placed.inmate.location, null);
  });

  it("sem fonte válida não há localização atual", () => {
    const placed = place({
      inmateRouteActive: true,
      lookupStatus: "OUT_OF_WINDOW",
      recordedAt: at(INMATE_FIX_WINDOW_MS + 1),
      officerFix: {
        latitude: 2.2,
        longitude: 2.2,
        recordedAt: at(INMATE_FIX_WINDOW_MS + 1),
      },
    });
    assert.equal(placed.inmate.location, null);
    sameCase(placed, track());
  });
});
