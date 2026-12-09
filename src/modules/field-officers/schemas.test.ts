import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fieldOfficerListWhere } from "./list-where";
import { createFieldOfficerSchema } from "./schemas";

describe("cadastro do policial em campo", () => {
  it("aceita o raio entre 50 e 50.000 metros", () => {
    assert.equal(
      createFieldOfficerSchema.parse({
        fullName: "Ana Souza",
        corps: "PENAL",
        radiusMeters: 50,
      }).radiusMeters,
      50,
    );
    assert.equal(
      createFieldOfficerSchema.parse({
        fullName: "Ana Souza",
        corps: "HIGHWAY",
        radiusMeters: "50000",
      }).radiusMeters,
      50000,
    );
  });

  it("aceita todo o estado sem raio", () => {
    const parsed = createFieldOfficerSchema.parse({
      fullName: "Ana Souza",
      corps: "PENAL",
      statewide: true,
    });
    assert.equal(parsed.statewide, true);
    assert.equal(parsed.radiusMeters, 1000);
  });

  it("recusa raio fora da faixa da medida protetiva", () => {
    assert.equal(
      createFieldOfficerSchema.safeParse({
        fullName: "Ana Souza",
        corps: "PENAL",
        radiusMeters: 49,
      }).success,
      false,
    );
    assert.equal(
      createFieldOfficerSchema.safeParse({
        fullName: "Ana Souza",
        corps: "PENAL",
        radiusMeters: 50001,
      }).success,
      false,
    );
    assert.equal(
      createFieldOfficerSchema.safeParse({
        fullName: "Ana Souza",
        corps: "BOMBEIROS",
        radiusMeters: 500,
      }).success,
      false,
    );
  });
});

describe("lista de apoio policial", () => {
  it("deixa de fora quem foi excluído", () => {
    assert.deepEqual(fieldOfficerListWhere(), { removedAt: null });
    assert.equal(fieldOfficerListWhere("  rua  ").removedAt, null);
  });
});
