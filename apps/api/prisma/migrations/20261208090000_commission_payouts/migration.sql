-- CreateTable
CREATE TABLE "CommissionPayout" (
    "id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "batchId" UUID,
    "fileName" TEXT NOT NULL,
    "total" DECIMAL(18,4) NOT NULL,
    "agentCount" INTEGER NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "note" TEXT,
    "lockedById" UUID NOT NULL,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionPayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionPayoutShare" (
    "id" UUID NOT NULL,
    "payoutId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "lineKey" TEXT NOT NULL,
    "invoiceNo" TEXT NOT NULL,
    "invoiceDate" DATE NOT NULL,
    "customerName" TEXT NOT NULL,
    "itemNumber" TEXT NOT NULL,
    "orNo" TEXT NOT NULL,
    "collectionDate" DATE NOT NULL,
    "liters" DECIMAL(18,4) NOT NULL,
    "role" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "components" JSONB NOT NULL,

    CONSTRAINT "CommissionPayoutShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommissionPayout_month_lockedAt_idx" ON "CommissionPayout"("month", "lockedAt");

-- CreateIndex
CREATE INDEX "CommissionPayoutShare_payoutId_role_code_idx" ON "CommissionPayoutShare"("payoutId", "role", "code");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionPayoutShare_lineKey_role_key" ON "CommissionPayoutShare"("lineKey", "role");

-- AddForeignKey
ALTER TABLE "CommissionPayout" ADD CONSTRAINT "CommissionPayout_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionPayoutShare" ADD CONSTRAINT "CommissionPayoutShare_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "CommissionPayout"("id") ON DELETE CASCADE ON UPDATE CASCADE;

