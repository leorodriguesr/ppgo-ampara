import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { assertFieldOfficerTestDatabase } from "./field-officer-test-database";

describe("banco dos testes do policial", () => {
  it("recusa variável ausente, a porta 51214 e a homologação", () => {
    assert.throws(() => assertFieldOfficerTestDatabase(undefined));
    assert.throws(() =>
      assertFieldOfficerTestDatabase(
        "postgresql://postgres:postgres@localhost:51214/template1",
      ),
    );
    assert.throws(() =>
      assertFieldOfficerTestDatabase(
        "postgresql://usr@postgres-homo.ssp.go.gov.br:5432/ampara",
      ),
    );
  });

  it("aceita um Postgres local em outra porta", () => {
    const url = "postgresql://postgres@127.0.0.1:54329/field_officer_test";
    assert.equal(assertFieldOfficerTestDatabase(url), url);
  });
});
