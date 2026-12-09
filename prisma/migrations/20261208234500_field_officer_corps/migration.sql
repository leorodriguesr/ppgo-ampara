CREATE TYPE "FieldOfficerCorps" AS ENUM (
  'PENAL',
  'MILITARY',
  'CIVIL',
  'METROPOLITAN_GUARD',
  'FORENSIC',
  'FEDERAL',
  'HIGHWAY'
);

ALTER TABLE "field_officer" ADD COLUMN "corps" "FieldOfficerCorps";
