-- CreateEnum
CREATE TYPE "LocationGap" AS ENUM ('NONE', 'STALE', 'TRANSMISSION_DELAY', 'CLOCK_SKEW');

-- AlterTable
ALTER TABLE "protection_order"
ADD COLUMN "locationGap" "LocationGap" NOT NULL DEFAULT 'NONE',
ADD COLUMN "deviceClockOffsetMs" INTEGER,
ADD COLUMN "deviceClockObservedAt" TIMESTAMP(3);
