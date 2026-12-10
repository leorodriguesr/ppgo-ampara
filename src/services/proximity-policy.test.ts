import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  alertBlockReason,
  assessDeviceSignal,
  decideFoundGeofence,
  deviceLinkForActiveOrder,
  intervalAfterAbsence,
  classifyLocationGap,
  distanceIsCurrent,
  isTrustedClockSample,
  isVictimFixStale,
  listedAsSilent,
  planGeofenceCommit,
  roundTripClockOffset,
  shouldPersistVictimFix,
  signalOnBoard,
  stateAfterAbsence,
  victimFixProblem,
  refreshMsWhilePursuit,
  zoneFromLookup,
  zoneOnBoard,
} from "./proximity-policy";

const now = new Date("2026-11-04T18:00:00.000Z");

describe("fix da vítima", () => {
  it("recusa precisão ruim", () => {
    assert.equal(
      isVictimFixStale({ accuracyMeters: 800, recordedAt: now, now }),
      true,
    );
  });

  it("diz por que recusou", () => {
    assert.equal(
      victimFixProblem({ accuracyMeters: 800, recordedAt: now, now }),
      "poor_accuracy",
    );
    assert.equal(
      victimFixProblem({
        accuracyMeters: 20,
        recordedAt: new Date(now.getTime() - 3 * 60_000),
        now,
      }),
      "old_fix",
    );
    assert.equal(
      victimFixProblem({
        accuracyMeters: 20,
        recordedAt: new Date(now.getTime() + 3 * 60_000),
        now,
      }),
      "future_fix",
    );
    assert.equal(
      victimFixProblem({
        accuracyMeters: 20,
        recordedAt: new Date(now.getTime() + 30_000),
        now,
      }),
      null,
    );
  });

  it("aceita coordenada recente", () => {
    assert.equal(
      isVictimFixStale({
        accuracyMeters: 20,
        recordedAt: new Date(now.getTime() - 30_000),
        now,
      }),
      false,
    );
  });
});

describe("lista do acompanhamento", () => {
  it("tira da atenção quem está sem sinal", () => {
    assert.equal(zoneOnBoard("watch", "no_signal"), "clear");
    assert.equal(zoneOnBoard("watch", "stale_gps"), "clear");
    assert.equal(zoneOnBoard("watch", "no_background"), "clear");
    assert.equal(zoneOnBoard("watch", "unpaired"), "clear");
  });

  it("mantém atenção com aparelho em dia e violação mesmo sem sinal", () => {
    assert.equal(zoneOnBoard("watch", "ok"), "watch");
    assert.equal(zoneOnBoard("violation", "stale_gps"), "violation");
    assert.equal(zoneOnBoard("clear", "no_signal"), "clear");
  });

  it("busca de novo no ritmo da violação só enquanto a rota está ativa", () => {
    assert.equal(refreshMsWhilePursuit(true, 45_000), 5_000);
    assert.equal(refreshMsWhilePursuit(false, 45_000), 45_000);
  });
});

describe("ausência no Guardião", () => {
  it("não encerra violação", () => {
    assert.equal(stateAfterAbsence("VIOLATING"), "VIOLATING");
    assert.equal(intervalAfterAbsence("VIOLATING"), 5);
  });

  it("trata medida segura como fora da janela", () => {
    assert.equal(stateAfterAbsence("SAFE"), "SAFE");
    assert.equal(intervalAfterAbsence("SAFE"), 20);
    assert.equal(
      zoneFromLookup({
        lookupStatus: "OUT_OF_WINDOW",
        geofenceState: "SAFE",
        distanceMeters: 40,
        radiusMeters: 300,
        watchRadiusMeters: 1000,
      }),
      "clear",
    );
  });
});

describe("gravação e intervalo com o preso na lista", () => {
  it("não grava coordenada fora da área de atenção", () => {
    assert.equal(shouldPersistVictimFix(1500, 1000, false), false);
  });

  it("grava dentro da área e aperta o intervalo na violação", () => {
    const decision = decideFoundGeofence({
      radiusMeters: 300,
      watchRadiusMeters: 1000,
      distanceMeters: 120,
      currentState: "SAFE",
      pendingCount: 0,
    });
    assert.equal(decision.nextState, "VIOLATING");
    assert.equal(decision.persistFix, true);
    assert.equal(decision.nextCheckSeconds, 5);
    assert.equal(decision.shouldOpenAlert, true);
  });

  it("pede 10 segundos dentro da área de atenção e 20 fora dela", () => {
    const insideWatch = decideFoundGeofence({
      radiusMeters: 300,
      watchRadiusMeters: 1000,
      distanceMeters: 500,
      currentState: "SAFE",
      pendingCount: 0,
    });
    assert.equal(insideWatch.nextState, "SAFE");
    assert.equal(insideWatch.nextCheckSeconds, 10);

    const far = decideFoundGeofence({
      radiusMeters: 300,
      watchRadiusMeters: 1000,
      distanceMeters: 1400,
      currentState: "SAFE",
      pendingCount: 0,
    });
    assert.equal(far.nextState, "SAFE");
    assert.equal(far.persistFix, false);
    assert.equal(far.nextCheckSeconds, 20);
  });
});

describe("sinal do aparelho", () => {
  it("separa silêncio, GPS parado e permissão negada", () => {
    assert.equal(
      assessDeviceSignal({
        now,
        lastContactAt: new Date(now.getTime() - 10 * 60_000),
        lastGpsAt: now,
        expectedSeconds: 30,
        backgroundEnabled: true,
      }),
      "no_signal",
    );
    assert.equal(
      assessDeviceSignal({
        now,
        lastContactAt: now,
        lastGpsAt: new Date(now.getTime() - 10 * 60_000),
        expectedSeconds: 30,
        backgroundEnabled: true,
      }),
      "stale_gps",
    );
    assert.equal(
      assessDeviceSignal({
        now,
        lastContactAt: now,
        lastGpsAt: now,
        expectedSeconds: 30,
        backgroundEnabled: false,
      }),
      "no_background",
    );
  });

  it("marca sem posição na hora quando o aparelho avisa localização desligada", () => {
    assert.equal(
      assessDeviceSignal({
        now,
        lastContactAt: now,
        lastGpsAt: now,
        gpsOffAt: now,
        expectedSeconds: 30,
        backgroundEnabled: true,
      }),
      "stale_gps",
    );
  });

  it("GPS aceito vale só pelo prazo, mesmo sem ninguém apagar", () => {
    const signal = (gpsAgeMs: number) =>
      assessDeviceSignal({
        now,
        lastContactAt: now,
        lastGpsAt: new Date(now.getTime() - gpsAgeMs),
        gpsOffAt: null,
        expectedSeconds: 30,
        backgroundEnabled: true,
      });
    assert.equal(signal(2 * 60_000), "ok");
    assert.equal(signal(2 * 60_000 + 1), "stale_gps");
  });

  it("mostra pareado só com contato e GPS recentes", () => {
    assert.equal(
      deviceLinkForActiveOrder({
        hasActiveDevice: false,
        now,
        lastContactAt: now,
        lastGpsAt: now,
        expectedSeconds: 30,
        backgroundEnabled: true,
      }),
      "unpaired",
    );
    assert.equal(
      deviceLinkForActiveOrder({
        hasActiveDevice: true,
        now,
        lastContactAt: now,
        lastGpsAt: now,
        expectedSeconds: 30,
        backgroundEnabled: true,
      }),
      "paired",
    );
    assert.equal(
      deviceLinkForActiveOrder({
        hasActiveDevice: true,
        now,
        lastContactAt: now,
        lastGpsAt: new Date(now.getTime() - 10 * 60_000),
        expectedSeconds: 30,
        backgroundEnabled: true,
      }),
      "no_position",
    );
  });

  it("não libera alerta com a última posição sem sinal ou sem GPS", () => {
    assert.equal(
      alertBlockReason({
        hasActiveDevice: false,
        now,
        lastContactAt: now,
        lastGpsAt: now,
        expectedSeconds: 30,
      }),
      "unpaired",
    );
    assert.equal(
      alertBlockReason({
        hasActiveDevice: true,
        now,
        lastContactAt: new Date(now.getTime() - 10 * 60_000),
        lastGpsAt: now,
        expectedSeconds: 30,
      }),
      "no_signal",
    );
    assert.equal(
      alertBlockReason({
        hasActiveDevice: true,
        now,
        lastContactAt: now,
        lastGpsAt: null,
        expectedSeconds: 30,
      }),
      "no_position",
    );
    assert.equal(
      alertBlockReason({
        hasActiveDevice: true,
        now,
        lastContactAt: now,
        lastGpsAt: now,
        expectedSeconds: 30,
      }),
      null,
    );
  });
});

describe("posição atual e relógio", () => {
  const locked = {
    geofenceState: "SAFE" as const,
    pendingCount: 0,
    lastGpsAt: new Date(now.getTime() - 30_000),
    radiusMeters: 300,
    watchRadiusMeters: 1000,
  };
  const trustedClock = {
    offsetMs: 0,
    uncertaintyMs: 1_000,
    observedAt: now,
  };

  it("contato novo com GPS além de dois minutos não é acompanhamento normal", () => {
    assert.equal(
      assessDeviceSignal({
        now,
        lastContactAt: now,
        lastGpsAt: new Date(now.getTime() - 2 * 60_000 - 1),
        expectedSeconds: 45,
        backgroundEnabled: true,
      }),
      "stale_gps",
    );
    assert.equal(
      distanceIsCurrent({ signal: "stale_gps", lookupStatus: "OK" }),
      false,
    );
    assert.equal(
      distanceIsCurrent({ signal: "ok", lookupStatus: "FAILED" }),
      false,
    );
    assert.equal(distanceIsCurrent({ signal: "ok", lookupStatus: "OK" }), true);
    assert.equal(
      distanceIsCurrent({ signal: "unpaired", lookupStatus: "OK" }),
      false,
    );
  });

  it("não acusa sem sinal depois do despareamento", () => {
    const staleContact = new Date(now.getTime() - 10 * 60_000);
    assert.equal(
      signalOnBoard({
        hasActiveDevice: false,
        now,
        lastContactAt: staleContact,
        lastGpsAt: staleContact,
        expectedSeconds: 45,
        backgroundEnabled: null,
      }),
      "unpaired",
    );
    assert.equal(listedAsSilent("unpaired"), false);
    assert.equal(listedAsSilent("no_signal"), true);
    assert.equal(listedAsSilent("stale_gps"), true);
    assert.equal(listedAsSilent("no_background"), true);
    assert.equal(listedAsSilent("ok"), false);
    assert.equal(
      signalOnBoard({
        hasActiveDevice: true,
        now,
        lastContactAt: staleContact,
        lastGpsAt: staleContact,
        expectedSeconds: 45,
        backgroundEnabled: true,
      }),
      "no_signal",
    );
  });

  it("não deixa coordenada anterior substituir a mais nova dentro da janela", () => {
    const older = planGeofenceCommit({
      locked: { ...locked, geofenceState: "VIOLATING", pendingCount: 1 },
      recordedAt: new Date(locked.lastGpsAt.getTime() - 30_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 1000,
    });
    assert.equal(older.kind, "superseded");

    const equal = planGeofenceCommit({
      locked,
      recordedAt: locked.lastGpsAt,
      now,
      accuracyMeters: 20,
      distanceMeters: 100,
    });
    assert.equal(equal.kind, "superseded");
  });

  it("avalia a cerca com o estado bloqueado, não com o estado do início do pedido", () => {
    const winner = planGeofenceCommit({
      locked: { ...locked, geofenceState: "VIOLATING", pendingCount: 1 },
      recordedAt: now,
      now,
      accuracyMeters: 20,
      distanceMeters: 400,
    });
    assert.equal(winner.kind, "apply");
    if (winner.kind !== "apply") return;
    assert.equal(winner.evaluation.shouldResolveAlert, true);
    assert.equal(winner.evaluation.nextState, "SAFE");

    const fromStaleSnapshot = planGeofenceCommit({
      locked: { ...locked, geofenceState: "SAFE", pendingCount: 0 },
      recordedAt: now,
      now,
      accuracyMeters: 20,
      distanceMeters: 100,
    });
    assert.equal(fromStaleSnapshot.kind, "apply");
    if (fromStaleSnapshot.kind !== "apply") return;
    assert.equal(fromStaleSnapshot.evaluation.shouldOpenAlert, true);
    assert.equal(fromStaleSnapshot.evaluation.shouldResolveAlert, false);
  });

  it("recusa por tempo não avalia a cerca nem apaga um GPS mais novo", () => {
    const rejected = planGeofenceCommit({
      locked: {
        ...locked,
        lastGpsAt: new Date(now.getTime() - 5 * 60_000),
      },
      recordedAt: new Date(now.getTime() - 3 * 60_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 50,
    });
    assert.equal(rejected.kind, "contact");
    if (rejected.kind !== "contact") return;
    assert.equal(rejected.problem, "old_fix");
    assert.equal(rejected.gap, "STALE");

    const obsolete = planGeofenceCommit({
      locked,
      recordedAt: new Date(now.getTime() - 3 * 60_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 50,
    });
    assert.equal(obsolete.kind, "superseded");
  });

  it("acusa relógio só com captura fresca, horários concordantes e desvio estável", () => {
    const recordedAt = new Date(now.getTime() - 4 * 60_000);
    const fixAgeMs = 1_000;
    const deviceTime = new Date(recordedAt.getTime() + fixAgeMs);
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs,
        fixAgeUncertaintyMs: 100,
        fixAgeBasis: "monotonic",
        clock: {
          offsetMs: 4 * 60_000,
          uncertaintyMs: 1_000,
          observedAt: now,
        },
      }),
      "CLOCK_SKEW",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs,
        fixAgeUncertaintyMs: 100,
        fixAgeBasis: "monotonic",
        clock: trustedClock,
      }),
      "TRANSMISSION_DELAY",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 3 * 60_000,
        fixAgeUncertaintyMs: 100,
        fixAgeBasis: "monotonic",
        clock: {
          offsetMs: 4 * 60_000,
          uncertaintyMs: 1_000,
          observedAt: now,
        },
      }),
      "TRANSMISSION_DELAY",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs,
        fixAgeUncertaintyMs: 100,
        clock: {
          offsetMs: 4 * 60_000,
          uncertaintyMs: 1_000,
          observedAt: now,
        },
      }),
      "STALE",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        clock: {
          offsetMs: 4 * 60_000,
          uncertaintyMs: 1_000,
          observedAt: now,
        },
      }),
      "STALE",
    );
  });

  it("não guarda desvio quando a ida e volta cabe na margem dos dois minutos", () => {
    const slow = roundTripClockOffset({
      serverTimeMs: now.getTime(),
      deviceTimeMs: now.getTime() - 3 * 60_000,
      rttMs: 3 * 60_000,
    });
    assert.ok(slow);
    assert.equal(
      isTrustedClockSample(
        { ...slow, observedAt: now },
        now,
      ),
      false,
    );

    const tight = roundTripClockOffset({
      serverTimeMs: now.getTime(),
      deviceTimeMs: now.getTime() - 4 * 60_000,
      rttMs: 2_000,
    });
    assert.ok(tight);
    assert.equal(isTrustedClockSample({ ...tight, observedAt: now }, now), true);
    assert.ok(Math.abs(tight.offsetMs) - tight.uncertaintyMs > 2 * 60_000);
  });

  it("separa idade monotônica, idade wall e aplicativo antigo", () => {
    const recordedAt = new Date(now.getTime() - 4 * 60_000);
    const deviceTime = new Date(recordedAt.getTime() + 1_000);
    const skewed = {
      offsetMs: 4 * 60_000,
      uncertaintyMs: 1_000,
      observedAt: now,
    };

    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 3 * 60_000,
        fixAgeBasis: "monotonic",
        clock: skewed,
      }),
      "TRANSMISSION_DELAY",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 3 * 60_000,
        fixAgeBasis: "wall",
        clock: skewed,
      }),
      "TRANSMISSION_DELAY",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 1_000,
        fixAgeBasis: "wall",
        clock: skewed,
      }),
      "CLOCK_SKEW",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 1_000,
        fixAgeBasis: "wall",
      }),
      "STALE",
    );
    const rejectedWall = planGeofenceCommit({
      locked: {
        ...locked,
        lastGpsAt: new Date(now.getTime() - 10 * 60_000),
      },
      recordedAt,
      now,
      accuracyMeters: 20,
      distanceMeters: 100,
      deviceTime,
      fixAgeMs: 1_000,
      fixAgeBasis: "wall",
      clock: skewed,
    });
    assert.equal(rejectedWall.kind, "contact");
    if (rejectedWall.kind === "contact") {
      assert.equal(rejectedWall.gap, "CLOCK_SKEW");
    }
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 1_000,
        clock: skewed,
      }),
      "STALE",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: -5_000,
        fixAgeBasis: "monotonic",
        clock: skewed,
      }),
      "STALE",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: -5_000,
        fixAgeBasis: "wall",
        clock: skewed,
      }),
      "STALE",
    );
    assert.equal(
      classifyLocationGap({
        now,
        recordedAt,
        deviceTime,
        fixAgeMs: 1_000,
        fixAgeBasis: "monotonic",
      }),
      "STALE",
    );
  });

  it("aceita posição dentro da janela sem RTT e não acusa relógio por idade negativa", () => {
    const fresh = planGeofenceCommit({
      locked,
      recordedAt: new Date(now.getTime() - 10_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 100,
      fixAgeMs: 1_000,
      fixAgeBasis: "monotonic",
    });
    assert.equal(fresh.kind, "apply");

    const afterRestart = planGeofenceCommit({
      locked,
      recordedAt: new Date(now.getTime() - 20_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 100,
      fixAgeMs: 500,
      fixAgeBasis: "wall",
    });
    assert.equal(afterRestart.kind, "apply");

    const negativeButFresh = planGeofenceCommit({
      locked,
      recordedAt: new Date(now.getTime() - 15_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 100,
      fixAgeMs: -5_000,
      fixAgeBasis: "monotonic",
    });
    assert.equal(negativeButFresh.kind, "apply");

    const negativeAndOld = planGeofenceCommit({
      locked: {
        ...locked,
        lastGpsAt: new Date(now.getTime() - 10 * 60_000),
      },
      recordedAt: new Date(now.getTime() - 3 * 60_000),
      now,
      accuracyMeters: 20,
      distanceMeters: 40,
      deviceTime: new Date(now.getTime() - 3 * 60_000),
      fixAgeMs: -5_000,
      fixAgeBasis: "wall",
      clock: {
        offsetMs: 4 * 60_000,
        uncertaintyMs: 1_000,
        observedAt: now,
      },
    });
    assert.equal(negativeAndOld.kind, "contact");
    if (negativeAndOld.kind !== "contact") return;
    assert.equal(negativeAndOld.gap, "STALE");
  });
});
