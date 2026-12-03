-- AlterTable
ALTER TABLE "CollectionReportLine" DROP COLUMN "creditMemos";

-- CreateTable
CREATE TABLE "CollectionCreditMemo" (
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
    "cmDate" DATE NOT NULL,
    "cmNo" TEXT NOT NULL,
    "salesman" TEXT NOT NULL,
    "priceList" TEXT NOT NULL,

    CONSTRAINT "CollectionCreditMemo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CollectionCreditMemo_batchId_month_cmDate_idx" ON "CollectionCreditMemo"("batchId", "month", "cmDate");

-- CreateIndex
CREATE UNIQUE INDEX "CollectionCreditMemo_batchId_sourceRowNo_key" ON "CollectionCreditMemo"("batchId", "sourceRowNo");

-- AddForeignKey
ALTER TABLE "CollectionCreditMemo" ADD CONSTRAINT "CollectionCreditMemo_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

