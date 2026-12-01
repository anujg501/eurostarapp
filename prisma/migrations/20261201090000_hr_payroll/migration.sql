-- CreateTable
CREATE TABLE "HrEmployee" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "salary" INTEGER NOT NULL,
    "dutyIn" TEXT NOT NULL,
    "dutyOut" TEXT NOT NULL,
    "penaltyExempt" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "machinePin" TEXT,
    "mobile" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "joinedOn" TEXT,
    "bankHolder" TEXT,
    "bankAccount" TEXT,
    "ifsc" TEXT,
    "payLabel" TEXT NOT NULL DEFAULT 'SALARY',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrEmployee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrHoliday" (
    "date" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrHoliday_pkey" PRIMARY KEY ("date")
);

-- CreateTable
CREATE TABLE "HrOwnerLateDay" (
    "date" TEXT NOT NULL,
    "owner" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrOwnerLateDay_pkey" PRIMARY KEY ("date")
);

-- CreateTable
CREATE TABLE "HrManualPunch" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "times" TEXT NOT NULL,
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrManualPunch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrPayrollRun" (
    "month" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "result" TEXT NOT NULL,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrPayrollRun_pkey" PRIMARY KEY ("month")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrEmployee_code_key" ON "HrEmployee"("code");

-- CreateIndex
CREATE INDEX "HrManualPunch_date_idx" ON "HrManualPunch"("date");

-- CreateIndex
CREATE UNIQUE INDEX "HrManualPunch_employeeId_date_key" ON "HrManualPunch"("employeeId", "date");
