-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'FIELD_OFFICER_ROUTE';

-- AlterTable
ALTER TABLE "field_officer" ADD COLUMN "routeSlotAt" TIMESTAMP(3),
ADD COLUMN "routeSuccessAt" TIMESTAMP(3),
ADD COLUMN "routeOriginLatitude" DOUBLE PRECISION,
ADD COLUMN "routeOriginLongitude" DOUBLE PRECISION,
ADD COLUMN "routeDestinationLatitude" DOUBLE PRECISION,
ADD COLUMN "routeDestinationLongitude" DOUBLE PRECISION,
ADD COLUMN "routeTarget" TEXT,
ADD COLUMN "routeOccurrencePublicId" TEXT,
ADD COLUMN "routeDistanceMeters" INTEGER,
ADD COLUMN "routeDurationSeconds" INTEGER,
ADD COLUMN "routePoints" JSONB;
