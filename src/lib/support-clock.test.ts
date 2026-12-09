import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  playbackTrailAt,
  poseOnShift,
  positionAlongTrail,
  officerVisibleAt,
  segmentOverlapsShift,
  visibleOfficerPose,
  reportRouteLinks,
  reportRouteTarget,
  trailAlongRoute,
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
    assert.equal(poseOnShift(points, now + 60_000, false)?.latitude, -16.6);
    assert.equal(poseOnShift(points, now + 60_001, false), null);
    assert.equal(poseOnShift(points, now + 90_000, true)?.latitude, -16.6);
    assert.equal(segmentOverlapsShift(points, now - 120_000, now - 1), false);
    assert.equal(segmentOverlapsShift(points, now - 30_000, now + 30_000), true);
    assert.equal(segmentOverlapsShift(points, now + 120_000, now + 180_000), false);
    assert.equal(positionAlongTrail(points, null)?.latitude, -16.6);
    assert.deepEqual(
      trailUntil(points, now + 30_000).map((point) => point.latitude),
      [-16.7, -16.65],
    );
    assert.equal(trailUntil(points, now - 1).length, 0);
    assert.equal(trailUntil(points, null).length, 2);
  });

  it("no play, a viatura segue o gps gravado e passa pela curva", () => {
    const points = [
      { latitude: -16.7, longitude: -49.2, recordedAt: new Date(now).toISOString() },
      { latitude: -16.7, longitude: -49.19, recordedAt: new Date(now + 30_000).toISOString() },
      { latitude: -16.69, longitude: -49.19, recordedAt: new Date(now + 60_000).toISOString() },
    ];
    const start = trailAlongRoute(points, 0);
    const mid = trailAlongRoute(points, 0.5);
    const end = trailAlongRoute(points, 1);
    const corner = mid.at(-1);
    assert.equal(start.at(-1)?.latitude, -16.7);
    assert.equal(start.at(-1)?.longitude, -49.2);
    assert.ok(Math.abs((corner?.latitude ?? 0) + 16.7) < 0.002);
    assert.ok(Math.abs((corner?.longitude ?? 0) + 49.19) < 0.001);
    assert.equal(mid.some((point) => point.longitude === -49.2), true);
    assert.deepEqual(
      end.map((point) => point.latitude),
      [-16.7, -16.7, -16.69],
    );
  });

  it("no horário do play, o rastro segue a curva já gravada", () => {
    const points = [
      { latitude: -16.7, longitude: -49.21, recordedAt: new Date(now).toISOString() },
      { latitude: -16.7, longitude: -49.2, recordedAt: new Date(now + 60_000).toISOString() },
      { latitude: -16.7, longitude: -49.19, recordedAt: new Date(now + 90_000).toISOString() },
      { latitude: -16.69, longitude: -49.19, recordedAt: new Date(now + 120_000).toISOString() },
    ];
    const start = playbackTrailAt(points, now + 60_000, now + 120_000, 0);
    const mid = playbackTrailAt(points, now + 60_000, now + 120_000, 0.5);
    assert.equal(start.at(-1)?.longitude, -49.2);
    assert.equal(start.some((point) => point.longitude === -49.21), true);
    const waiting = playbackTrailAt(points, now - 120_000, now + 60_000, 0);
    assert.equal(waiting.at(-1)?.longitude, -49.21);
    assert.ok(Math.abs((mid.at(-1)?.longitude ?? 0) + 49.19) < 0.001);
    assert.equal(mid.some((point) => point.longitude === -49.21), true);
  });

  it("a linha da rota existe só depois de iniciar e some ao encerrar", () => {
    const links = reportRouteLinks({
      occurrencePublicId: "medida-1",
      events: [
        {
          officerId: "ana",
          createdAt: new Date(now),
          metadata: { status: "ok", occurrencePublicId: "medida-1", destination: "victim" },
        },
        {
          officerId: "ana",
          createdAt: new Date(now + 1_000),
          metadata: { status: "started", occurrencePublicId: "medida-1", destination: "victim" },
        },
        {
          officerId: "ana",
          createdAt: new Date(now + 5_000),
          metadata: { status: "started", occurrencePublicId: "outra", destination: "inmate" },
        },
        {
          officerId: "bia",
          createdAt: new Date(now + 2_000),
          metadata: { status: "started", occurrencePublicId: "medida-1", destination: "inmate" },
        },
        {
          officerId: "bia",
          createdAt: new Date(now + 8_000),
          metadata: { status: "released", occurrencePublicId: "medida-1", destination: "inmate" },
        },
      ],
    });
    assert.deepEqual(
      links.map((link) => [link.officerId, link.target, link.endedAt != null]),
      [
        ["ana", "victim", true],
        ["bia", "inmate", true],
      ],
    );
    assert.equal(reportRouteTarget(links, "bia", now + 3_000), "inmate");
    assert.equal(reportRouteTarget(links, "bia", now + 8_000), null);
    assert.equal(reportRouteTarget(links, "ana", now + 1_500), "victim");
    assert.equal(reportRouteTarget(links, "ana", now + 6_000), null);
  });

  it("rota ainda aberta continua até o fim do relatório", () => {
    const links = reportRouteLinks({
      occurrencePublicId: "medida-1",
      events: [
        {
          officerId: "ana",
          createdAt: new Date(now),
          metadata: { status: "started", occurrencePublicId: "medida-1", destination: "victim" },
        },
      ],
    });
    assert.equal(links[0]?.endedAt, null);
    assert.equal(reportRouteTarget(links, "ana", now + 60_000), "victim");
  });

  it("um gps no aviso permanece até o fim da violação", () => {
    const officer = [
      { latitude: -16.73, longitude: -49.28, recordedAt: new Date(now + 14_000).toISOString() },
    ];
    const track = [
      { zone: "WATCH", recordedAt: new Date(now).toISOString() },
      { zone: "VIOLATION", recordedAt: new Date(now + 7_000).toISOString() },
      { zone: "VIOLATION", recordedAt: new Date(now + 42_000).toISOString() },
      { zone: "OUTSIDE", recordedAt: new Date(now + 54_000).toISOString() },
    ];
    assert.equal(officerVisibleAt(track, officer, now + 1_000), true);
    assert.equal(officerVisibleAt(track, officer, now - 1_000), false);
    assert.equal(officerVisibleAt(track, officer, now + 20_000), true);
    assert.equal(officerVisibleAt(track, officer, now + 42_000), true);
    assert.equal(officerVisibleAt(track, officer, now + 50_000), false);
    assert.equal(visibleOfficerPose(officer, track, now + 30_000, false)?.latitude, -16.73);
    assert.equal(visibleOfficerPose(officer, track, now + 54_000, false), null);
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
