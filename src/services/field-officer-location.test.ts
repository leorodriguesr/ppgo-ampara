import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FRESH_FIX_MS, victimFixProblem } from "@/services/proximity-policy";
import {
  OFFICER_CURRENT_WINDOW_MS,
  officerFixIsCurrent,
  officerNextSendSeconds,
} from "@/services/field-officer-location";

const now = new Date("2026-12-03T20:00:00.000Z");

function at(ageMs: number) {
  return new Date(now.getTime() - ageMs);
}

function current(overrides: Partial<Parameters<typeof officerFixIsCurrent>[0]> = {}) {
  return officerFixIsCurrent({
    now,
    lastContactAt: now,
    recordedAt: at(30_000),
    accuracyMeters: 25,
    radiusMeters: 500,
    gpsOffAt: null,
    ...overrides,
  });
}

describe("posição do policial", () => {
  it("trata como atual até 90 segundos com precisão dentro do raio", () => {
    assert.equal(OFFICER_CURRENT_WINDOW_MS, 90_000);
    assert.equal(current(), true);
    assert.equal(current({ recordedAt: at(90_000), accuracyMeters: 500, radiusMeters: 500 }), true);
  });

  it("guarda a lógica da vítima nos dois minutos e não usa essa janela como posição atual", () => {
    const recordedAt = at(FRESH_FIX_MS + 1_000);
    assert.equal(victimFixProblem({ recordedAt, now, accuracyMeters: 25 }), "old_fix");
    assert.equal(current({ recordedAt, lastContactAt: now }), false);
  });

  it("ponto entregue agora com idade acima de 90 segundos fica como última posição", () => {
    assert.equal(current({ recordedAt: at(91_000), lastContactAt: now }), false);
  });

  it("precisão acima de 500 metros ou maior que o raio não é centro atual", () => {
    assert.equal(current({ accuracyMeters: 501 }), false);
    assert.equal(current({ accuracyMeters: 400, radiusMeters: 300 }), false);
  });

  it("pede posição a cada 5s com rota iniciada e a cada 45s sem rota", () => {
    assert.equal(officerNextSendSeconds(null), 45);
    assert.equal(officerNextSendSeconds(now), 5);
  });

  it("contato atrasado, GPS desligado ou ponto no futuro não entra no raio", () => {
    assert.equal(current({ lastContactAt: at(91_000) }), false);
    assert.equal(current({ gpsOffAt: now }), false);
    assert.equal(current({ recordedAt: new Date(now.getTime() + 5_000) }), false);
  });
});
