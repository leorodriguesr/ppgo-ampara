const BLOCKED_PORT = "51214";

export function assertFieldOfficerTestDatabase(value: string | undefined) {
  if (!value?.trim()) {
    throw new Error(
      "FIELD_OFFICER_TEST_DATABASE_URL ausente. O teste não usa o banco de desenvolvimento.",
    );
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("FIELD_OFFICER_TEST_DATABASE_URL inválida.");
  }

  const port = url.port || (url.protocol === "postgresql:" ? "5432" : "");
  if (port === BLOCKED_PORT || value.includes(`:${BLOCKED_PORT}`)) {
    throw new Error(
      "FIELD_OFFICER_TEST_DATABASE_URL aponta para a porta 51214. O teste foi recusado.",
    );
  }

  const host = url.hostname.toLowerCase();
  if (host.endsWith("ssp.go.gov.br")) {
    throw new Error(
      "FIELD_OFFICER_TEST_DATABASE_URL aponta para a homologação. O teste foi recusado.",
    );
  }

  return value;
}
