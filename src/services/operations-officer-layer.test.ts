import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  officerMarkerLabel,
  officerMarkerTone,
  orderMarkers,
  selectedOfficerRadius,
  trackMarkerStructure,
  withOfficerLayer,
} from "@/services/operations-officer-layer";
import type { OperationsOfficer, OperationsTrack } from "@/types/operations";

const track = {
  orderId: "order-1",
  publicId: "pub-1",
  judicialRef: "123",
  radiusMeters: 500,
  watchRadiusMeters: 1000,
  geofenceState: "VIOLATING",
  zone: "violation",
  lastDistanceM: 40,
  lastCheckAt: null,
  lastContactAt: null,
  lastGpsAt: null,
  lookupStatus: "OK",
  signal: "ok",
  locationGap: "NONE",
  distanceFresh: true,
  victim: {
    name: "Ana",
    phone: null,
    location: {
      latitude: -16.68,
      longitude: -49.25,
      recordedAt: "2026-12-03T18:00:00.000Z",
    },
  },
  inmate: {
    name: "Bruno",
    phone: null,
    location: {
      latitude: -16.681,
      longitude: -49.251,
      recordedAt: "2026-12-03T18:00:00.000Z",
    },
  },
  alertId: "alert-1",
} satisfies OperationsTrack;

const currentOfficer: OperationsOfficer = {
  id: "officer-1",
  name: "Paulo Lima",
  radiusMeters: 800,
  statewide: false,
  current: true,
  latitude: -16.7,
  longitude: -49.3,
  recordedAt: "2026-12-03T18:00:00.000Z",
};

const staleOfficer: OperationsOfficer = {
  ...currentOfficer,
  id: "officer-2",
  name: "Rui Costa",
  current: false,
  recordedAt: "2026-12-03T15:04:00.000Z",
};

describe("camada dos policiais no acompanhamento", () => {
  it("não altera os marcadores das medidas", () => {
    const alone = orderMarkers([track]);
    const layered = withOfficerLayer([track], [currentOfficer, staleOfficer]);
    assert.deepEqual(layered.orders, alone);
    assert.equal(layered.officers.length, 2);
  });

  it("usa o texto de posição desatualizada e o cinza da última posição", () => {
    assert.equal(officerMarkerLabel(currentOfficer), "Paulo Lima");
    assert.equal(officerMarkerTone(currentOfficer), "current");
    assert.match(officerMarkerLabel(staleOfficer), /posição desatualizada às/);
    assert.equal(officerMarkerTone(staleOfficer), "stale");
  });

  it("mantém o marcador quando só a coordenada muda", () => {
    const moved = {
      ...track,
      signal: "stale_gps" as const,
      distanceFresh: false,
      victim: {
        ...track.victim,
        location: {
          latitude: -16.69,
          longitude: -49.26,
          recordedAt: "2026-12-03T18:05:00.000Z",
        },
      },
    };
    assert.equal(trackMarkerStructure(track), trackMarkerStructure(moved));
  });

  it("troca a forma do marcador quando a zona ou o preso entram ou saem", () => {
    const watch = { ...track, zone: "watch" as const };
    const withoutInmate = {
      ...track,
      inmate: { ...track.inmate, location: null },
    };
    const pursuit = {
      ...withoutInmate,
      zone: "clear" as const,
      supportPursuit: true,
      inmate: track.inmate,
    };
    assert.notEqual(trackMarkerStructure(track), trackMarkerStructure(watch));
    assert.notEqual(trackMarkerStructure(track), trackMarkerStructure(withoutInmate));
    assert.notEqual(
      trackMarkerStructure(withoutInmate),
      trackMarkerStructure(pursuit),
    );
  });

  it("mostra o raio só do policial selecionado", () => {
    assert.equal(selectedOfficerRadius([currentOfficer], null), null);
    assert.equal(selectedOfficerRadius([currentOfficer], "outro"), null);
    assert.deepEqual(selectedOfficerRadius([currentOfficer], "officer-1"), {
      latitude: -16.7,
      longitude: -49.3,
      radiusMeters: 800,
    });
  });
});
