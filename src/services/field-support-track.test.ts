import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  selectCurrentInmateFix,
  shouldLookupInmateFromOfficer,
  INMATE_FIX_WINDOW_MS,
  victimInmateCandidate,
} from "@/services/inmate-fix";
import { OFFICER_CURRENT_WINDOW_MS } from "@/services/field-officer-location";
import { SUPPORT_CURRENT_MS } from "@/lib/support-clock";
import {
  activeRouteDestination,
  activeRouteLinks,
  boardEpisodeStartedAt,
  officerTrackPhase,
  pursuitAnchor,
  reportSupportWindow,
  selectInmateFix,
  routeFollowIsLive,
  shouldAppendInmatePoint,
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

  it("consulta o Guardião pelo policial só sem posição válida das duas fontes", () => {
    const now = new Date("2026-12-07T18:00:00.000Z");
    const fresh = new Date(now.getTime() - 10_000);
    const stale = new Date(now.getTime() - INMATE_FIX_WINDOW_MS - 1);
    const victim = { latitude: 1, longitude: 1, recordedAt: fresh };
    const officer = { latitude: 2, longitude: 2, recordedAt: fresh };
    assert.equal(INMATE_FIX_WINDOW_MS, OFFICER_CURRENT_WINDOW_MS);
    assert.equal(INMATE_FIX_WINDOW_MS, SUPPORT_CURRENT_MS);
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: true,
        now,
        victim: null,
        officer: null,
      }),
      true,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: true,
        now,
        victim,
        officer: null,
      }),
      false,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: true,
        now,
        victim: null,
        officer,
      }),
      false,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: true,
        now,
        victim: { ...victim, recordedAt: stale },
        officer: { ...officer, recordedAt: stale },
      }),
      true,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: true,
        targetsInmate: false,
        now,
        victim: null,
        officer: null,
      }),
      false,
    );
    assert.equal(
      shouldLookupInmateFromOfficer({
        routeMatchesOrder: false,
        targetsInmate: true,
        now,
        victim: null,
        officer: null,
      }),
      false,
    );
  });

  it("escolhe a posição válida mais recente e o empate fica com a vítima", () => {
    const now = new Date("2026-12-07T18:00:00.000Z");
    const victim = {
      latitude: 5,
      longitude: 6,
      recordedAt: new Date(now.getTime() - 20_000),
    };
    const officer = {
      latitude: 3,
      longitude: 4,
      recordedAt: new Date(now.getTime() - 10_000),
    };
    assert.equal(
      selectCurrentInmateFix({ now, victim, officer })?.latitude,
      3,
    );
    assert.equal(
      selectCurrentInmateFix({
        now,
        victim,
        officer: { ...officer, recordedAt: victim.recordedAt },
      })?.source,
      "victim",
    );
    assert.equal(
      selectCurrentInmateFix({
        now,
        victim: { ...victim, recordedAt: new Date(now.getTime() - INMATE_FIX_WINDOW_MS - 1) },
        officer,
      })?.source,
      "officer",
    );
    assert.equal(
      selectCurrentInmateFix({
        now,
        victim: { ...victim, recordedAt: new Date(now.getTime() - INMATE_FIX_WINDOW_MS - 1) },
        officer: { ...officer, recordedAt: new Date(now.getTime() - INMATE_FIX_WINDOW_MS - 1) },
      }),
      null,
    );
    assert.equal(
      victimInmateCandidate({
        lookupStatus: "OUT_OF_WINDOW",
        latitude: 1,
        longitude: 2,
        recordedAt: victim.recordedAt,
      }),
      null,
    );
    assert.equal(
      selectCurrentInmateFix({
        now,
        victim: victimInmateCandidate({
          lookupStatus: "OUT_OF_WINDOW",
          latitude: 1,
          longitude: 2,
          recordedAt: victim.recordedAt,
        }),
        officer,
      })?.source,
      "officer",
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

  it("um alerta posterior não esconde a viatura já gravada no período", () => {
    const from = new Date("2026-12-05T00:00:00.000Z");
    const to = new Date("2026-12-05T23:59:59.000Z");
    const window = reportSupportWindow({ from, to });
    assert.equal(window.from.toISOString(), from.toISOString());
    assert.equal(window.to.toISOString(), to.toISOString());
  });
});
