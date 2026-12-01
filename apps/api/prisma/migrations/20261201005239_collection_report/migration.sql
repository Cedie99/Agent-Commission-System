-- AlterTable
ALTER TABLE "ImportBatch" ADD COLUMN     "reportStats" JSONB;

-- CreateTable
CREATE TABLE "CollectionReportLine" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "sourceRowNo" INTEGER NOT NULL,
    "month" TEXT NOT NULL,
    "invoiceDate" DATE NOT NULL,
    "invoiceNo" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "itemNumber" TEXT NOT NULL,
    "itemDescription" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "orDate" DATE NOT NULL,
    "orNo" TEXT NOT NULL,
    "salesman" TEXT NOT NULL,
    "priceList" TEXT NOT NULL,
    "creditMemos" JSONB NOT NULL DEFAULT '[]',
    "adjQuantity" DECIMAL(18,4),
    "adjAmount" DECIMAL(18,4),
    "excluded" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "adjustedById" UUID,
    "adjustedAt" TIMESTAMP(3),

    CONSTRAINT "CollectionReportLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportAgent" (
    "id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,

    CONSTRAINT "ReportAgent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CollectionReportLine_batchId_month_orDate_idx" ON "CollectionReportLine"("batchId", "month", "orDate");

-- CreateIndex
CREATE UNIQUE INDEX "CollectionReportLine_batchId_sourceRowNo_key" ON "CollectionReportLine"("batchId", "sourceRowNo");

-- CreateIndex
CREATE UNIQUE INDEX "ReportAgent_position_key" ON "ReportAgent"("position");

-- AddForeignKey
ALTER TABLE "CollectionReportLine" ADD CONSTRAINT "CollectionReportLine_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
