-- routeStartedAt antigo foi copiado do cálculo da rota até o agressor.
-- Nesta versão ele só existe depois que o servidor confirma Iniciar.
UPDATE "field_officer"
SET "routeStartedAt" = NULL
WHERE "routeStartedAt" IS NOT NULL;
