import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  activeRouteDestination,
  activeRouteLinks,
  boardEpisodeStartedAt,
  officerTrackPhase,
  pursuitAnchor,
  reportSupportFrom,
  selectInmateFix,
  routeFollowIsLive,
  shouldAppendInmatePoint,
  shouldLookupInmateFromOfficer,
  shouldStoreOfficerPoint,
  supportMoved,
  trailsForBoard,
} from "@/services/field-support-track";

describe("percurso do apoio policial", () => {
  it("grava cada envio e ignora o mesmo ponto", () => {
    assert.equal(supportMoved(null, { latitude: 0, longitude: 0 }), true);
    assert.equal(
      supportMoved(
        { latitude: 0, longitude: 0 },
        { latitude: 0, longitude: 0 },
      ),
      false,
    );
    assert.equal(
      supportMoved(
        { latitude: 0, longitude: 0 },
        { latitude: 0.0001, longitude: 0 },
      ),
      true,
    );
  });

  it("no painel, depois da violação, fica só quem gerou a rota nesta ocorrência", () => {
    const started = new Date("2026-12-04T18:00:00.000Z");
    const trails = trailsForBoard({
      postViolationOrderIds: new Set(["order-1"]),
      episodeStartedAt: new Map([["order-1", started]]),
      points: [
        {
          officerId: "a",
          orderId: "order-1",
          latitude: 0,
          longitude: 0,
          phase: "NEARBY",
          recordedAt: new Date("2026-12-04T18:05:00.000Z"),
        },
        {
          officerId: "old",
          orderId: "order-1",
          latitude: 9,
          longitude: 9,
          phase: "PURSUIT",
          recordedAt: new Date("2026-12-01T18:05:00.000Z"),
        },
        {
          officerId: "b",
          orderId: "order-1",
          latitude: 1,
          longitude: 1,
          phase: "PURSUIT",
          recordedAt: new Date("2026-12-04T18:06:00.000Z"),
        },
        {
          officerId: "a",
          orderId: "order-2",
          latitude: 2,
          longitude: 2,
          phase: "NEARBY",
          recordedAt: new Date("2026-12-04T18:06:00.000Z"),
        },
      ],
    });
    assert.deepEqual(
      trails.map((trail) => trail.officerId),
      ["b", "a"],
    );
  });

  it("não grava posição antiga nem repete o mesmo ponto", () => {
    const previous = {
      latitude: 0,
      longitude: 0,
      recordedAt: new Date("2026-12-04T18:00:02.000Z"),
    };
    assert.equal(
      shouldAppendInmatePoint({
        previous,
        next: { latitude: 1, longitude: 1 },
        recordedAt: new Date("2026-12-04T18:00:01.000Z"),
      }),
      false,
    );
    assert.equal(
      shouldAppendInmatePoint({
        previous,
        next: { latitude: 0, longitude: 0 },
        recordedAt: new Date("2026-12-04T18:00:03.000Z"),
      }),
      false,
    );
    assert.equal(
      shouldAppendInmatePoint({
        previous,
        next: { latitude: 0.001, longitude: 0 },
        recordedAt: new Date("2026-12-04T18:00:03.000Z"),
      }),
      true,
    );
  });

  it("sem alerta, o painel começa no início mais antigo entre as viaturas", () => {
    const first = new Date("2026-12-04T18:00:00.000Z");
    const second = new Date("2026-12-04T18:20:00.000Z");
    const started = boardEpisodeStartedAt({
      routeStartedAts: [second, first],
    });
    assert.equal(started?.toISOString(), first.toISOString());
    const trails = trailsForBoard({
      postViolationOrderIds: new Set(["order-1"]),
      episodeStartedAt: new Map([["order-1", started ?? first]]),
      points: [
        {
          officerId: "a",
          orderId: "order-1",
          latitude: 1,
          longitude: 1,
          phase: "PURSUIT",
          recordedAt: new Date("2026-12-04T17:50:00.000Z"),
        },
        {
          officerId: "a",
          orderId: "order-1",
          latitude: 2,
          longitude: 2,
          phase: "PURSUIT",
          recordedAt: new Date("2026-12-04T18:05:00.000Z"),
        },
        {
          officerId: "b",
          orderId: "order-1",
          latitude: 3,
          longitude: 3,
          phase: "PURSUIT",
          recordedAt: new Date("2026-12-04T18:25:00.000Z"),
        },
      ],
    });
    assert.deepEqual(
      trails.map((trail) => trail.points.length),
      [1, 1],
    );
  });

  it("com alerta, o corte continua em openedAt", () => {
    const opened = new Date("2026-12-04T18:00:00.000Z");
    const started = boardEpisodeStartedAt({
      alertOpenedAt: opened,
      routeStartedAts: [new Date("2026-12-04T18:30:00.000Z")],
    });
    assert.equal(started?.toISOString(), opened.toISOString());
  });

  it("a rota segue ativa só com contato e ponto dentro de 90 segundos", () => {
    const now = new Date("2026-12-05T18:00:00.000Z");
    const live = {
      now,
      lastContactAt: new Date(now.getTime() - 30_000),
      recordedAt: new Date(now.getTime() - 30_000),
    };
    assert.equal(routeFollowIsLive(live), true);
    assert.equal(
      routeFollowIsLive({
        ...live,
        recordedAt: new Date(now.getTime() - 91_000),
      }),
      false,
    );
    assert.equal(routeFollowIsLive({ ...live, lastContactAt: null }), false);
  });

  it("a linha vai ao destino escolhido e não troca vítima por agressor", () => {
    const victim = { latitude: 1, longitude: 2 };
    const inmate = { latitude: 3, longitude: 4 };
    assert.deepEqual(
      activeRouteDestination({ target: "victim", victim, inmate }),
      victim,
    );
    assert.deepEqual(
      activeRouteDestination({ target: "inmate", victim, inmate }),
      inmate,
    );
    assert.equal(
      activeRouteDestination({ target: "inmate", victim, inmate: null }),
      null,
    );
    const now = new Date("2026-12-05T18:00:00.000Z");
    const links = activeRouteLinks({
      now,
      officers: [
        {
          id: "to-victim",
          routeTarget: "victim",
          routeOccurrencePublicId: "pub-1",
          routeSuccessAt: now,
          routeStartedAt: now,
          lastContactAt: now,
          recordedAt: now,
        },
        {
          id: "calculated",
          routeTarget: "inmate",
          routeOccurrencePublicId: "pub-1",
          routeSuccessAt: now,
          routeStartedAt: null,
          lastContactAt: now,
          recordedAt: now,
        },
        {
          id: "quiet",
          routeTarget: "inmate",
          routeOccurrencePublicId: "pub-1",
          routeSuccessAt: now,
          routeStartedAt: now,
          lastContactAt: new Date(now.getTime() - 91_000),
          recordedAt: now,
        },
      ],
      orders: [
        {
          orderId: "order-1",
          publicId: "pub-1",
          victim,
          inmate,
        },
      ],
    });
    assert.deepEqual(links, [
      {
        officerId: "to-victim",
        orderId: "order-1",
        latitude: 1,
        longitude: 2,
      },
    ]);
  });

  it("consulta o preso a partir do policial só com rota até o agressor e violação encerrada", () => {
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: true,
        violationOpen: true,
      }),
      false,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: false,
        violationOpen: false,
      }),
      false,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: true,
        violationOpen: false,
      }),
      true,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: false,
        targetsInmate: true,
        violationOpen: false,
      }),
      false,
    );
  });

  it("escolhe a posição real mais recente do agressor", () => {
    const fromVictim = {
      latitude: 5,
      longitude: 6,
      recordedAt: "2026-12-04T18:20:00.000Z",
    };
    const fromOfficer = {
      latitude: 3,
      longitude: 4,
      recordedAt: "2026-12-04T18:10:00.000Z",
    };
    const lastKnown = {
      latitude: 1,
      longitude: 2,
      recordedAt: "2026-12-04T18:00:00.000Z",
    };
    assert.equal(
      selectInmateFix({ fromVictim, fromOfficer, lastKnown })?.latitude,
      5,
    );
    assert.equal(
      selectInmateFix({
        fromVictim: { ...fromVictim, recordedAt: "2026-12-04T18:05:00.000Z" },
        fromOfficer: { ...fromOfficer, recordedAt: "2026-12-04T18:30:00.000Z" },
        lastKnown,
      })?.latitude,
      3,
    );
    assert.equal(
      selectInmateFix({ fromVictim: null, fromOfficer, lastKnown })?.latitude,
      3,
    );
    assert.equal(
      selectInmateFix({ fromVictim, fromOfficer: null, lastKnown })?.latitude,
      5,
    );
    const tied = selectInmateFix({
      fromVictim,
      fromOfficer: { ...fromOfficer, recordedAt: fromVictim.recordedAt },
      lastKnown,
    });
    assert.equal(tied?.latitude, 5);
    assert.equal(
      selectInmateFix({
        fromVictim,
        fromOfficer: { ...fromOfficer, recordedAt: fromVictim.recordedAt },
        lastKnown,
      })?.latitude,
      tied?.latitude,
    );
    assert.equal(
      selectInmateFix({ fromVictim: null, fromOfficer: null, lastKnown })?.latitude,
      1,
    );
    assert.equal(
      selectInmateFix({
        fromVictim: null,
        fromOfficer: { ...fromOfficer, simulated: true },
        lastKnown,
      })?.latitude,
      1,
    );
    assert.equal(
      selectInmateFix({
        fromVictim,
        fromOfficer: {
          latitude: 9,
          longitude: 9,
          recordedAt: "2026-12-04T18:40:00.000Z",
          simulated: true,
        },
        lastKnown,
      })?.latitude,
      5,
    );
    const seen = selectInmateFix({ fromVictim, fromOfficer, lastKnown });
    assert.equal(
      selectInmateFix({
        fromVictim,
        fromOfficer: { ...fromOfficer, recordedAt: "2026-12-04T18:01:00.000Z" },
        lastKnown,
      })?.latitude,
      seen?.latitude,
    );
  });

  it("o painel usa a posição achada a partir do policial", () => {
    const anchor = pursuitAnchor({
      latestPursuitInmate: {
        latitude: 3,
        longitude: 4,
        recordedAt: "2026-12-04T18:10:00.000Z",
      },
      violationInmate: {
        latitude: 1,
        longitude: 2,
        recordedAt: "2026-12-04T18:00:00.000Z",
      },
      lastInmate: {
        latitude: 5,
        longitude: 6,
        recordedAt: "2026-12-04T18:20:00.000Z",
      },
    });
    assert.equal(anchor?.latitude, 3);
  });

  it("o primeiro ponto da rota entra mesmo parado; o seguinte respeita 1 m", () => {
    const started = new Date("2026-12-05T14:00:00.000Z");
    const same = { latitude: -16.68, longitude: -49.25 };
    assert.equal(
      shouldStoreOfficerPoint({
        previous: { ...same, recordedAt: new Date("2026-12-05T13:50:00.000Z") },
        next: same,
        routeStartedAt: started,
      }),
      true,
    );
    assert.equal(
      shouldStoreOfficerPoint({
        previous: { ...same, recordedAt: new Date("2026-12-05T14:05:00.000Z") },
        next: same,
        routeStartedAt: started,
      }),
      false,
    );
    assert.equal(
      shouldStoreOfficerPoint({
        previous: { ...same, recordedAt: new Date("2026-12-05T13:50:00.000Z") },
        next: same,
        routeStartedAt: null,
      }),
      false,
    );
  });

  it("grava a rota inteira e, sem rota, só quem esteve no raio", () => {
    assert.equal(officerTrackPhase({ routeHere: true, nearby: false }), "PURSUIT");
    assert.equal(officerTrackPhase({ routeHere: true, nearby: true }), "PURSUIT");
    assert.equal(officerTrackPhase({ routeHere: false, nearby: true }), "NEARBY");
    assert.equal(officerTrackPhase({ routeHere: false, nearby: false }), null);
  });

  it("o relatório do apoio corta no alerta deste episódio", () => {
    const from = new Date("2026-12-05T00:00:00.000Z");
    const to = new Date("2026-12-05T23:59:59.000Z");
    const episode = new Date("2026-12-05T14:00:00.000Z");
    assert.equal(
      reportSupportFrom({ from, to, episodeStartedAt: episode }).toISOString(),
      episode.toISOString(),
    );
    assert.equal(
      reportSupportFrom({
        from,
        to,
        episodeStartedAt: new Date("2026-12-06T10:00:00.000Z"),
      }).toISOString(),
      from.toISOString(),
    );
    assert.equal(
      reportSupportFrom({
        from,
        to,
        episodeStartedAt: new Date("2026-12-04T10:00:00.000Z"),
      }).toISOString(),
      from.toISOString(),
    );
  });
});
