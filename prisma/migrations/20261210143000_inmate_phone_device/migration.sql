-- CreateTable
CREATE TABLE "inmate_pairing_token" (
    "id" TEXT NOT NULL,
    "inmateId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "PairingTokenStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inmate_pairing_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inmate_device" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "inmateId" TEXT NOT NULL,
    "status" "DeviceStatus" NOT NULL DEFAULT 'ACTIVE',
    "platform" TEXT NOT NULL,
    "deviceBrand" TEXT,
    "deviceModel" TEXT,
    "pushToken" TEXT,
    "deviceTokenHash" TEXT NOT NULL,
    "appVersion" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "backgroundEnabled" BOOLEAN,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "accuracyMeters" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "gpsOffAt" TIMESTAMP(3),
    "pairedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inmate_device_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inmate_pairing_token_tokenHash_key" ON "inmate_pairing_token"("tokenHash");

-- CreateIndex
CREATE INDEX "inmate_pairing_token_inmateId_status_idx" ON "inmate_pairing_token"("inmateId", "status");

-- CreateIndex
CREATE INDEX "inmate_pairing_token_expiresAt_idx" ON "inmate_pairing_token"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "inmate_device_publicId_key" ON "inmate_device"("publicId");

-- CreateIndex
CREATE UNIQUE INDEX "inmate_device_deviceTokenHash_key" ON "inmate_device"("deviceTokenHash");

-- CreateIndex
CREATE INDEX "inmate_device_inmateId_status_idx" ON "inmate_device"("inmateId", "status");

-- Um aparelho ativo por preso.
CREATE UNIQUE INDEX "inmate_device_one_active_key" ON "inmate_device"("inmateId") WHERE "status" = 'ACTIVE';

-- AddForeignKey
ALTER TABLE "inmate_pairing_token" ADD CONSTRAINT "inmate_pairing_token_inmateId_fkey" FOREIGN KEY ("inmateId") REFERENCES "inmate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inmate_device" ADD CONSTRAINT "inmate_device_inmateId_fkey" FOREIGN KEY ("inmateId") REFERENCES "inmate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
