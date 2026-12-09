import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FRESH_FIX_MS,
  assessDeviceSignal,
} from "@/services/proximity-policy";
import { pointInGoias } from "@/lib/goias";
import {
  includeOccurrence,
  officerCoversPoint,
  pointInsideOfficerRadius,
} from "@/services/field-occurrences";

const now = new Date("2026-12-03T21:00:00.000Z");

function inside(accuracyMeters: number | null, radius = 200) {
  return pointInsideOfficerRadius({
    officerLatitude: 0,
    officerLongitude: 0,
    officerAccuracyMeters: 40,
    radiusMeters: radius,
    point: { latitude: 0, longitude: 0, accuracyMeters },
  });
}

describe("ocorrência no raio do policial", () => {
  it("entra com a vítima válida mesmo sem o agressor", () => {
    assert.equal(
      includeOccurrence({
        officerCurrent: true,
        violationOpen: true,
        victimValid: true,
        victimInside: true,
        aggressorValid: false,
        aggressorInside: false,
      }),
      true,
    );
  });

  it("entra com o agressor válido mesmo sem a vítima", () => {
    assert.equal(
      includeOccurrence({
        officerCurrent: true,
        violationOpen: true,
        victimValid: false,
        victimInside: false,
        aggressorValid: true,
        aggressorInside: true,
      }),
      true,
    );
  });

  it("fica de fora sem posição válida dentro do raio", () => {
    assert.equal(
      includeOccurrence({
        officerCurrent: true,
        violationOpen: true,
        victimValid: true,
        victimInside: false,
        aggressorValid: true,
        aggressorInside: false,
      }),
      false,
    );
  });

  it("não trata a zona de observação como ocorrência", () => {
    assert.equal(
      includeOccurrence({
        officerCurrent: true,
        violationOpen: false,
        victimValid: true,
        victimInside: true,
        aggressorValid: true,
        aggressorInside: true,
      }),
      false,
    );
  });

  it("não inclui ocorrência quando o policial não está atual", () => {
    assert.equal(
      includeOccurrence({
        officerCurrent: false,
        violationOpen: true,
        victimValid: true,
        victimInside: true,
        aggressorValid: true,
        aggressorInside: true,
      }),
      false,
    );
  });

  it("com todo o estado, cobre Goiás e deixa de fora quem está fora", () => {
    assert.equal(pointInGoias(-16.6869, -49.2648), true);
    assert.equal(pointInGoias(-23.55, -46.63), false);
    assert.equal(
      officerCoversPoint({
        statewide: true,
        officerLatitude: -16.7,
        officerLongitude: -49.3,
        officerAccuracyMeters: 20,
        radiusMeters: 500,
        point: { latitude: -13.44, longitude: -49.15 },
      }),
      true,
    );
    assert.equal(
      officerCoversPoint({
        statewide: true,
        officerLatitude: -16.7,
        officerLongitude: -49.3,
        officerAccuracyMeters: 20,
        radiusMeters: 500,
        point: { latitude: -23.55, longitude: -46.63 },
      }),
      false,
    );
  });

  it("soma a precisão guardada e recusa a margem que passa do raio", () => {
    assert.equal(inside(null, 40), true);
    assert.equal(inside(50, 90), true);
    assert.equal(inside(51, 90), false);
  });

  it("a vítima além de dois minutos não fica válida para o raio", () => {
    const signal = assessDeviceSignal({
      now,
      lastContactAt: now,
      lastGpsAt: new Date(now.getTime() - FRESH_FIX_MS - 1_000),
      expectedSeconds: 45,
      backgroundEnabled: true,
    });
    assert.equal(signal, "stale_gps");
  });
});
