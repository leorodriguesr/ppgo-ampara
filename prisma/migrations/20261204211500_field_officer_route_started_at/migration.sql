-- AlterTable
ALTER TABLE "field_officer" ADD COLUMN "routeStartedAt" TIMESTAMP(3);

-- Rotas do agressor já gravadas recebem o sucesso atual como início.
UPDATE "field_officer"
SET "routeStartedAt" = "routeSuccessAt"
WHERE "routeTarget" = 'inmate'
  AND "routeSuccessAt" IS NOT NULL
  AND "routeStartedAt" IS NULL;
