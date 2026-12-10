import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { inmateQrPayload } from "@/services/inmate-pairing";
import { inmatePhoneNextSendSeconds } from "@/services/inmate-phone-location";

describe("QR e ritmo do celular do preso", () => {
  it("carrega só o token opaco", () => {
    const payload = inmateQrPayload("token-opaco");
    assert.equal(payload, "mulhersegura://pair?token=token-opaco");
  });

  it("pede o envio no ciclo de 5 segundos", () => {
    assert.equal(inmatePhoneNextSendSeconds(), 5);
  });
});
