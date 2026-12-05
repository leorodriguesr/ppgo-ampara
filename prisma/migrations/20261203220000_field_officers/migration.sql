-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'FIELD_OFFICER_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'FIELD_OFFICER_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'FIELD_OFFICER_REMOVED';

-- CreateTable
CREATE TABLE "field_officer" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phone" TEXT,
    "radiusMeters" INTEGER NOT NULL,
    "removedAt" TIMESTAMP(3),
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "accuracyMeters" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "lastContactAt" TIMESTAMP(3),
    "gpsOffAt" TIMESTAMP(3),
    "backgroundEnabled" BOOLEAN,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "field_officer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_officer_pairing_token" (
    "id" TEXT NOT NULL,
    "fieldOfficerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "PairingTokenStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_officer_pairing_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_officer_device" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "fieldOfficerId" TEXT NOT NULL,
    "status" "DeviceStatus" NOT NULL DEFAULT 'ACTIVE',
    "platform" TEXT NOT NULL,
    "deviceBrand" TEXT,
    "deviceModel" TEXT,
    "pushToken" TEXT,
    "deviceTokenHash" TEXT NOT NULL,
    "appVersion" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "backgroundEnabled" BOOLEAN,
    "pairedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "field_officer_device_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "field_officer_publicId_key" ON "field_officer"("publicId");

-- CreateIndex
CREATE INDEX "field_officer_createdById_idx" ON "field_officer"("createdById");

-- CreateIndex
CREATE INDEX "field_officer_removedAt_idx" ON "field_officer"("removedAt");

-- CreateIndex
CREATE UNIQUE INDEX "field_officer_pairing_token_tokenHash_key" ON "field_officer_pairing_token"("tokenHash");

-- CreateIndex
CREATE INDEX "field_officer_pairing_token_fieldOfficerId_status_idx" ON "field_officer_pairing_token"("fieldOfficerId", "status");

-- CreateIndex
CREATE INDEX "field_officer_pairing_token_expiresAt_idx" ON "field_officer_pairing_token"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "field_officer_device_publicId_key" ON "field_officer_device"("publicId");

-- CreateIndex
CREATE UNIQUE INDEX "field_officer_device_deviceTokenHash_key" ON "field_officer_device"("deviceTokenHash");

-- CreateIndex
CREATE INDEX "field_officer_device_fieldOfficerId_status_idx" ON "field_officer_device"("fieldOfficerId", "status");

-- Um aparelho ativo por policial.
CREATE UNIQUE INDEX "field_officer_device_one_active_key" ON "field_officer_device"("fieldOfficerId") WHERE "status" = 'ACTIVE';

-- AddForeignKey
ALTER TABLE "field_officer" ADD CONSTRAINT "field_officer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_officer_pairing_token" ADD CONSTRAINT "field_officer_pairing_token_fieldOfficerId_fkey" FOREIGN KEY ("fieldOfficerId") REFERENCES "field_officer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_officer_device" ADD CONSTRAINT "field_officer_device_fieldOfficerId_fkey" FOREIGN KEY ("fieldOfficerId") REFERENCES "field_officer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
