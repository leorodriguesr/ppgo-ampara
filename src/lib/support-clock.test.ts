import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  positionAlongTrail,
  trailUntil,
  supportInmateDrawing,
  supportPositionIsStale,
  supportRecordedLabel,
  supportStoredLabel,
} from "@/lib/support-clock";
import { shouldAppendInmatePoint } from "@/services/field-support-track";

describe("posição do acompanhamento", () => {
  const now = Date.parse("2026-12-04T18:00:00.000Z");

  it("marca o preso desatualizado só depois de 90 segundos", () => {
    const fresh = new Date(now - 90_000).toISOString();
    const stale = new Date(now - 90_001).toISOString();
    assert.equal(supportPositionIsStale(fresh, now), false);
    assert.equal(supportPositionIsStale(stale, now), true);
    assert.equal(supportPositionIsStale(undefined, now), false);
    assert.match(
      supportRecordedLabel("João", stale, now),
      /João · posição desatualizada às \d{2}:\d{2}/,
    );
    assert.doesNotMatch(supportRecordedLabel("João", fresh, now), /desatualizada/);
  });

  it("o relatório histórico mostra o horário gravado sem classificá-lo", () => {
    const old = new Date(now - 3 * 60 * 60 * 1000).toISOString();
    const label = supportStoredLabel("Viatura", old);
    assert.match(label, /Viatura · \d{2}:\d{2}/);
    assert.equal(label.includes("desatualizada"), false);
    assert.equal(supportPositionIsStale(old, now), true);
  });

  it("coloca o policial no horário, sem antecipar a chegada", () => {
    const points = [
      { latitude: -16.7, longitude: -49.2, recordedAt: new Date(now).toISOString() },
      { latitude: -16.6, longitude: -49.2, recordedAt: new Date(now + 60_000).toISOString() },
    ];
    assert.equal(positionAlongTrail([], now), null);
    assert.equal(positionAlongTrail(points, now - 1), null);
    const mid = positionAlongTrail(points, now + 30_000);
    assert.equal(mid?.latitude, -16.65);
    assert.equal(positionAlongTrail(points, now + 90_000)?.latitude, -16.6);
    assert.equal(positionAlongTrail(points, null)?.latitude, -16.6);
    assert.deepEqual(
      trailUntil(points, now + 30_000).map((point) => point.latitude),
      [-16.7, -16.65],
    );
    assert.equal(trailUntil(points, now - 1).length, 0);
    assert.equal(trailUntil(points, null).length, 2);
  });

  it("desenha marcador com um ponto e linha a partir de dois", () => {
    assert.deepEqual(supportInmateDrawing(0), { line: false, marker: false });
    assert.deepEqual(supportInmateDrawing(1), { line: false, marker: true });
    assert.deepEqual(supportInmateDrawing(4), { line: true, marker: true });
  });

  it("duas viaturas serializadas não invertem nem duplicam o ponto", () => {
    const series: Array<{ latitude: number; longitude: number; recordedAt: Date }> = [];
    const arrivals = [
      { latitude: -16.68, longitude: -49.25, recordedAt: new Date(now + 2_000), vehicle: "A" },
      { latitude: -16.68, longitude: -49.25, recordedAt: new Date(now + 1_000), vehicle: "B" },
      { latitude: -16.681, longitude: -49.25, recordedAt: new Date(now + 3_000), vehicle: "B" },
    ];
    const ordered = [...arrivals].sort(
      (left, right) => left.recordedAt.getTime() - right.recordedAt.getTime(),
    );
    for (const arrival of ordered) {
      const previous = series.at(-1) ?? null;
      if (
        shouldAppendInmatePoint({
          previous,
          next: arrival,
          recordedAt: arrival.recordedAt,
        })
      ) {
        series.push(arrival);
      }
    }
    assert.deepEqual(
      series.map((point) => point.recordedAt.toISOString()),
      [new Date(now + 1_000).toISOString(), new Date(now + 3_000).toISOString()],
    );
  });
});
