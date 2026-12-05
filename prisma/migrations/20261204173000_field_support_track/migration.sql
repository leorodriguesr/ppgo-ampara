-- CreateEnum
CREATE TYPE "FieldSupportPhase" AS ENUM ('NEARBY', 'PURSUIT');

-- CreateTable
CREATE TABLE "field_officer_track_point" (
    "id" TEXT NOT NULL,
    "fieldOfficerId" TEXT NOT NULL,
    "protectionOrderId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "phase" "FieldSupportPhase" NOT NULL,

    CONSTRAINT "field_officer_track_point_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pursuit_inmate_point" (
    "id" TEXT NOT NULL,
    "protectionOrderId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pursuit_inmate_point_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "field_officer_track_point_protectionOrderId_recordedAt_idx" ON "field_officer_track_point"("protectionOrderId", "recordedAt");

-- CreateIndex
CREATE INDEX "field_officer_track_point_fieldOfficerId_protectionOrderId_recordedAt_idx" ON "field_officer_track_point"("fieldOfficerId", "protectionOrderId", "recordedAt");

-- CreateIndex
CREATE INDEX "pursuit_inmate_point_protectionOrderId_recordedAt_idx" ON "pursuit_inmate_point"("protectionOrderId", "recordedAt");

-- AddForeignKey
ALTER TABLE "field_officer_track_point" ADD CONSTRAINT "field_officer_track_point_fieldOfficerId_fkey" FOREIGN KEY ("fieldOfficerId") REFERENCES "field_officer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_officer_track_point" ADD CONSTRAINT "field_officer_track_point_protectionOrderId_fkey" FOREIGN KEY ("protectionOrderId") REFERENCES "protection_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pursuit_inmate_point" ADD CONSTRAINT "pursuit_inmate_point_protectionOrderId_fkey" FOREIGN KEY ("protectionOrderId") REFERENCES "protection_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
