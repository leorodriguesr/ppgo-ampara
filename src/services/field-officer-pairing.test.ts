import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fieldOfficerQrPayload } from "@/services/field-officer-pairing";

describe("QR de pareamento do policial", () => {
  it("carrega só o token opaco", () => {
    const token = "token-opaco";
    const payload = fieldOfficerQrPayload(token);

    assert.equal(payload, "mulhersegura://pair?token=token-opaco");
    assert.equal(payload.includes("nome"), false);
    assert.equal(payload.includes("telefone"), false);
  });
});
