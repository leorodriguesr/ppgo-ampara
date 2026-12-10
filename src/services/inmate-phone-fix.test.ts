import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INMATE_FIX_WINDOW_MS } from "@/services/inmate-fix";
import {
  freshInmatePhoneFix,
  realInmateLookupSource,
} from "@/services/inmate-phone-fix";

const now = new Date("2026-12-10T15:00:00.000Z");

describe("ponto do celular do preso", () => {
  it("aceita a coordenada recebida dentro de 90 segundos", () => {
    const fix = freshInmatePhoneFix({
      now,
      latitude: -16.68,
      longitude: -49.25,
      recordedAt: new Date(now.getTime() - 4_000),
      receivedAt: new Date(now.getTime() - 1_000),
      gpsOffAt: null,
    });

    assert.equal(fix?.latitude, -16.68);
    assert.equal(fix?.longitude, -49.25);
  });

  it("recusa GPS desligado, coordenada ausente e ponto calado", () => {
    const base = {
      now,
      latitude: -16.68,
      longitude: -49.25,
      recordedAt: now,
      receivedAt: now,
      gpsOffAt: null,
    };

    assert.equal(freshInmatePhoneFix({ ...base, gpsOffAt: now }), null);
    assert.equal(freshInmatePhoneFix({ ...base, latitude: null }), null);
    assert.equal(
      freshInmatePhoneFix({
        ...base,
        receivedAt: new Date(now.getTime() - INMATE_FIX_WINDOW_MS - 1),
      }),
      null,
    );
  });

  it("preso pareado não cai no Guardião", () => {
    const phone = {
      latitude: -16.68,
      longitude: -49.25,
      recordedAt: now,
      receivedAt: now,
      gpsOffAt: null,
    };
    assert.equal(realInmateLookupSource(null, now), "guardiao");
    assert.equal(realInmateLookupSource(phone, now), "phone");
    assert.equal(
      realInmateLookupSource(
        {
          ...phone,
          receivedAt: new Date(now.getTime() - INMATE_FIX_WINDOW_MS - 1),
        },
        now,
      ),
      "phone-unavailable",
    );
  });
});
