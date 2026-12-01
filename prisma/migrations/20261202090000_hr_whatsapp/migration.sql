-- CreateTable
CREATE TABLE "HrKyc" (
    "employeeId" TEXT NOT NULL,
    "step" TEXT NOT NULL DEFAULT 'lang',
    "language" TEXT,
    "selfieDocId" TEXT,
    "idDocId" TEXT,
    "chequeDocId" TEXT,
    "rulesAcceptedAt" TIMESTAMP(3),
    "rulesText" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrKyc_pkey" PRIMARY KEY ("employeeId")
);

-- CreateTable
CREATE TABLE "HrDocument" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrWaMessage" (
    "id" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "employeeId" TEXT,
    "who" TEXT,
    "kind" TEXT NOT NULL,
    "body" TEXT,
    "waId" TEXT,
    "status" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrWaMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrSlipDelivery" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "invitedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrSlipDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrDocument_employeeId_idx" ON "HrDocument"("employeeId");

-- CreateIndex
CREATE INDEX "HrWaMessage_phone_createdAt_idx" ON "HrWaMessage"("phone", "createdAt");

-- CreateIndex
CREATE INDEX "HrWaMessage_createdAt_idx" ON "HrWaMessage"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HrSlipDelivery_month_employeeId_key" ON "HrSlipDelivery"("month", "employeeId");
