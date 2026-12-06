import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GOOGLE_ROUTES_FIELD_MASK } from "@/config/field-route";
import { fieldRouteBodySchema } from "@/modules/field-route/schemas";
import {
  acceptedRouteHeading,
  decodeEncodedPolyline,
  encodePolyline,
  committedRouteStartedAt,
  fieldRouteDecision,
  googleRouteIntervalSeconds,
  googleRoutesCall,
  keptRouteStartedAt,
  parseGoogleRoutesBody,
  resolveRoutingOrigin,
  routeStartedAtAfterGoogleFailure,
  routeStartedAtAfterRelease,
  type StoredFieldRoute,
} from "@/services/field-route-policy";

const origin = { latitude: -16.68, longitude: -49.26 };
const victim = { latitude: -16.681, longitude: -49.261 };
const aggressor = { latitude: -16.6812, longitude: -49.261 };

function stored(overrides: Partial<StoredFieldRoute> = {}): StoredFieldRoute {
  return {
    successAt: new Date("2026-12-03T12:00:00.000Z"),
    origin,
    destinationPoint: victim,
    target: "victim",
    occurrencePublicId: "oc-1",
    distanceMeters: 400,
    durationSeconds: 80,
    points: [origin, victim],
    ...overrides,
  };
}

describe("pedido ao Google Routes", () => {
  it("pede só as duas coordenadas, sem trânsito e sem dados pessoais", () => {
    const call = googleRoutesCall(origin, victim);
    assert.equal(call.fieldMask, GOOGLE_ROUTES_FIELD_MASK);
    assert.equal(call.fieldMask, "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline");
    assert.deepEqual(Object.keys(call.body).sort(), [
      "destination",
      "origin",
      "routingPreference",
      "travelMode",
    ]);
    assert.equal(call.body.travelMode, "DRIVE");
    assert.equal(call.body.routingPreference, "TRAFFIC_UNAWARE");
    const text = JSON.stringify(call.body);
    assert.equal(text.includes("fullName"), false);
    assert.equal(text.includes("phone"), false);
    assert.equal(text.includes("oc-1"), false);
    assert.equal("heading" in call.body.origin.location, false);
    assert.equal("routeModifiers" in call.body, false);
  });

  it("encaminha o rumo válido e omite o rumo inutilizável", () => {
    const withHeading = googleRoutesCall(origin, victim, 90.4);
    assert.equal(withHeading.body.origin.location.heading, 90);
    assert.equal(withHeading.body.travelMode, "DRIVE");
    const without = googleRoutesCall(origin, victim, acceptedRouteHeading(400));
    assert.equal("heading" in without.body.origin.location, false);
    assert.equal(acceptedRouteHeading(null), null);
    const live = { latitude: -16.6802, longitude: -49.2602, accuracyMeters: 12 };
    assert.deepEqual(resolveRoutingOrigin(origin, live, true), {
      latitude: live.latitude,
      longitude: live.longitude,
    });
    assert.deepEqual(resolveRoutingOrigin(origin, { ...live, accuracyMeters: 80 }, true), origin);
    assert.deepEqual(resolveRoutingOrigin(origin, live, false), origin);
  });

  it("desvio confirmado recalcula sem esperar 60 s e 150 m", () => {
    const drifted = {
      latitude: origin.latitude + 20 / 111_320,
      longitude: origin.longitude,
    };
    const now = new Date("2026-12-03T12:00:10.000Z");
    assert.equal(
      fieldRouteDecision({
        now,
        stored: stored(),
        occurrencePublicId: "oc-1",
        target: "victim",
        origin: drifted,
        destinationPoint: victim,
        offRoute: true,
      }),
      "call",
    );
    assert.equal(
      fieldRouteDecision({
        now,
        stored: stored(),
        occurrencePublicId: "oc-1",
        target: "victim",
        origin: drifted,
        destinationPoint: victim,
      }),
      "cache",
    );
  });

  it("o agressor em acompanhamento espera 5 s e o pedido aceita o rumo", () => {
    assert.equal(
      googleRouteIntervalSeconds({
        sameTarget: true,
        offRoute: false,
        destinationMoved: true,
        target: "inmate",
        accompanimentActive: true,
      }),
      5,
    );
    assert.equal(
      googleRouteIntervalSeconds({
        sameTarget: true,
        offRoute: true,
        destinationMoved: false,
        target: "inmate",
        accompanimentActive: true,
      }),
      5,
    );
    assert.equal(
      googleRouteIntervalSeconds({
        sameTarget: true,
        offRoute: false,
        destinationMoved: true,
        target: "inmate",
        accompanimentActive: false,
      }),
      15,
    );
    assert.equal(
      googleRouteIntervalSeconds({
        sameTarget: true,
        offRoute: false,
        destinationMoved: true,
        target: "victim",
        accompanimentActive: true,
      }),
      15,
    );
    const parsed = fieldRouteBodySchema.parse({
      publicId: "oc-1",
      destination: "inmate",
      heading: 180,
      offRoute: true,
      origin: { latitude: -16.68, longitude: -49.26, accuracyMeters: 10 },
    });
    assert.equal(parsed.heading, 180);
    assert.equal(parsed.offRoute, true);
    assert.equal(fieldRouteBodySchema.parse({
      publicId: "oc-1",
      destination: "victim",
    }).offRoute, false);
    assert.equal(
      fieldRouteBodySchema.safeParse({
        publicId: "oc-1",
        destination: "inmate",
        heading: 400,
      }).success,
      false,
    );
  });

  it("lê distância, duração e a linha codificada", () => {
    const encoded = encodePolyline([origin, victim]);
    const parsed = parseGoogleRoutesBody({
      routes: [
        {
          distanceMeters: 1200,
          duration: "180s",
          polyline: { encodedPolyline: encoded },
        },
      ],
    });
    assert.equal(parsed?.distanceMeters, 1200);
    assert.equal(parsed?.durationSeconds, 180);
    const points = decodeEncodedPolyline(parsed?.encodedPolyline ?? "");
    assert.equal(points.length, 2);
    assert.ok(Math.abs(points[0].latitude - origin.latitude) < 0.00002);
    assert.ok(Math.abs(points[1].longitude - victim.longitude) < 0.00002);
  });

  it("a segunda rota do mesmo destino dentro da janela reaproveita a linha", () => {
    const decision = fieldRouteDecision({
      now: new Date("2026-12-03T12:00:30.000Z"),
      stored: stored(),
      occurrencePublicId: "oc-1",
      target: "victim",
      origin,
      destinationPoint: victim,
    });
    assert.equal(decision, "cache");
  });

  it("trocar para o agressor pede a rota na hora", () => {
    const decision = fieldRouteDecision({
      now: new Date("2026-12-03T12:00:05.000Z"),
      stored: stored(),
      occurrencePublicId: "oc-1",
      target: "inmate",
      origin,
      destinationPoint: aggressor,
    });
    assert.equal(decision, "call");
  });

  it("a rota da vítima recalcula quando ela muda de lugar dentro do minuto", () => {
    const movedVictim = { latitude: victim.latitude + 0.0004, longitude: victim.longitude };
    const nudge = { latitude: victim.latitude + 0.0001, longitude: victim.longitude };
    assert.equal(
      fieldRouteDecision({
        now: new Date("2026-12-03T12:00:20.000Z"),
        stored: stored(),
        occurrencePublicId: "oc-1",
        target: "victim",
        origin,
        destinationPoint: movedVictim,
      }),
      "call",
    );
    assert.equal(
      fieldRouteDecision({
        now: new Date("2026-12-03T12:02:00.000Z"),
        stored: stored(),
        occurrencePublicId: "oc-1",
        target: "victim",
        origin,
        destinationPoint: nudge,
      }),
      "cache",
    );
  });

  it("a rota da vítima acompanha a vítima e ignora o agressor", () => {
    const later = new Date("2026-12-03T12:02:00.000Z");
    const movedVictim = { latitude: victim.latitude + 0.002, longitude: victim.longitude };
    assert.equal(
      fieldRouteDecision({
        now: later,
        stored: stored(),
        occurrencePublicId: "oc-1",
        target: "victim",
        origin,
        destinationPoint: victim,
      }),
      "cache",
    );
    assert.equal(
      fieldRouteDecision({
        now: later,
        stored: stored(),
        occurrencePublicId: "oc-1",
        target: "victim",
        origin,
        destinationPoint: movedVictim,
      }),
      "call",
    );
  });

  it("a rota do agressor acompanha o agressor e ignora a vítima", () => {
    const later = new Date("2026-12-03T12:02:00.000Z");
    const inmateRoute = stored({ target: "inmate", destinationPoint: aggressor });
    const movedAggressor = {
      latitude: aggressor.latitude + 0.002,
      longitude: aggressor.longitude,
    };
    assert.equal(
      fieldRouteDecision({
        now: later,
        stored: inmateRoute,
        occurrencePublicId: "oc-1",
        target: "inmate",
        origin,
        destinationPoint: aggressor,
      }),
      "cache",
    );
    assert.equal(
      fieldRouteDecision({
        now: later,
        stored: inmateRoute,
        occurrencePublicId: "oc-1",
        target: "inmate",
        origin,
        destinationPoint: movedAggressor,
      }),
      "call",
    );
  });
});

describe("início confirmado do acompanhamento", () => {
  const started = new Date("2026-12-04T18:00:00.000Z");
  const claimed = new Date("2026-12-04T18:10:00.000Z");
  const pursuit = {
    routeTarget: "inmate" as const,
    routeOccurrencePublicId: "oc-1",
    routeStartedAt: started,
  };

  it("calcular a rota não abre acompanhamento", () => {
    assert.equal(
      keptRouteStartedAt({
        destination: "inmate",
        occurrencePublicId: "oc-1",
        stored: null,
      }),
      null,
    );
    assert.equal(
      keptRouteStartedAt({
        destination: "victim",
        occurrencePublicId: "oc-1",
        stored: null,
      }),
      null,
    );
  });

  it("o recálculo do mesmo acompanhamento conserva o início", () => {
    const kept = keptRouteStartedAt({
      destination: "inmate",
      occurrencePublicId: "oc-1",
      stored: pursuit,
    });
    assert.equal(kept?.toISOString(), started.toISOString());
    assert.equal(
      committedRouteStartedAt({
        now: claimed,
        destination: "inmate",
        occurrencePublicId: "oc-1",
        stored: pursuit,
      }).toISOString(),
      started.toISOString(),
    );
  });

  it("a falha no Google conserva o início", () => {
    assert.equal(
      routeStartedAtAfterGoogleFailure(started)?.toISOString(),
      started.toISOString(),
    );
  });

  it("encerrar a rota limpa o início", () => {
    assert.equal(routeStartedAtAfterRelease(), null);
  });

  it("Iniciar grava o horário e outro destino não herda o início antigo", () => {
    assert.equal(
      committedRouteStartedAt({
        now: claimed,
        destination: "inmate",
        occurrencePublicId: "oc-1",
        stored: null,
      }).toISOString(),
      claimed.toISOString(),
    );
    assert.equal(
      keptRouteStartedAt({
        destination: "victim",
        occurrencePublicId: "oc-1",
        stored: pursuit,
      }),
      null,
    );
    assert.equal(
      keptRouteStartedAt({
        destination: "inmate",
        occurrencePublicId: "oc-2",
        stored: pursuit,
      }),
      null,
    );
  });

  it("a vítima também conserva o início depois de confirmado", () => {
    const victimPursuit = {
      routeTarget: "victim" as const,
      routeOccurrencePublicId: "oc-1",
      routeStartedAt: started,
    };
    assert.equal(
      keptRouteStartedAt({
        destination: "victim",
        occurrencePublicId: "oc-1",
        stored: victimPursuit,
      })?.toISOString(),
      started.toISOString(),
    );
  });
});
