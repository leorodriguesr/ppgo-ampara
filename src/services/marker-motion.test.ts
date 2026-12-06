import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { glidePosition, planMarkerMove } from "@/services/marker-motion";
import type { MarkerFix } from "@/services/marker-motion";

const expectedMs = 5_000;

function fix(latitude: number, recordedAt: number): MarkerFix {
  return { latitude, longitude: -49.25, recordedAt };
}

function plan(
  previous: MarkerFix | null,
  next: MarkerFix,
  now: number,
  displayed = previous ?? next,
) {
  return planMarkerMove({
    previous,
    next,
    displayed,
    now,
    startedAt: now,
    expectedIntervalMs: expectedMs,
  });
}

describe("deslize do marcador", () => {
  it("percorre o intervalo de 5s e para na coordenada recebida", () => {
    const previous = fix(-16.68, 0);
    const next = fix(-16.681, 5_000);
    const move = plan(previous, next, 5_000, previous);
    assert.equal(move.kind, "glide");
    if (move.kind !== "glide" || !move.motion.glide) return;
    assert.equal(move.motion.glide.durationMs, 5_000);
    const arrived = glidePosition(move.motion.glide, 10_000);
    assert.equal(arrived.done, true);
    assert.equal(arrived.latitude, next.latitude);
    assert.equal(arrived.longitude, next.longitude);
    const later = glidePosition(move.motion.glide, 99_000);
    assert.equal(later.latitude, next.latitude);
    assert.equal(later.longitude, next.longitude);
  });

  it("encurta o deslize quando o ponto chega atrasado", () => {
    const move = plan(fix(-16.68, 0), fix(-16.681, 5_000), 7_000);
    assert.equal(move.kind, "glide");
    if (move.kind !== "glide" || !move.motion.glide) return;
    assert.equal(move.motion.glide.durationMs, 3_000);
  });

  it("não volta com coordenada antiga", () => {
    const previous = fix(-16.681, 10_000);
    const older = fix(-16.68, 9_000);
    assert.equal(plan(previous, older, 11_000).kind, "ignore");
    assert.equal(plan(previous, previous, 11_000).kind, "ignore");
  });

  it("não desenha o caminho depois de 90s sem amostra", () => {
    const move = plan(fix(-16.68, 0), fix(-16.681, 90_000), 90_000);
    assert.equal(move.kind, "snap");
    if (move.kind !== "snap") return;
    assert.equal(move.motion.glide, null);
    assert.equal(move.motion.accepted?.recordedAt, 90_000);
  });

  it("assume o ponto quando o salto é tremor ou velocidade absurda", () => {
    assert.equal(plan(fix(-16.68, 0), fix(-16.68005, 5_000), 5_000).kind, "snap");
    assert.equal(plan(fix(-16.68, 0), fix(-16.7, 5_000), 5_000).kind, "snap");
    assert.equal(plan(fix(-16.68, 0), fix(-16.681, 8_000), 8_000).kind, "snap");
  });

  it("continua do ponto desenhado quando chega uma coordenada mais nova", () => {
    const displayed = fix(-16.6804, 2_000);
    const move = plan(fix(-16.68, 0), fix(-16.681, 5_000), 5_000, displayed);
    assert.equal(move.kind, "glide");
    if (move.kind !== "glide" || !move.motion.glide) return;
    assert.equal(move.motion.glide.fromLat, displayed.latitude);
    assert.equal(move.motion.glide.toLat, -16.681);
  });
});
