-- AlterEnum
ALTER TYPE "ImportType" ADD VALUE 'SALES_ORDERS';

-- CreateTable
CREATE TABLE "SalesOrderLine" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "sourceRowNo" INTEGER NOT NULL,
    "transactionCode" TEXT NOT NULL,
    "documentNo" TEXT NOT NULL,
    "documentKey" TEXT NOT NULL,
    "documentDate" DATE NOT NULL,
    "soNo" TEXT NOT NULL,
    "orderDate" DATE NOT NULL,
    "customerName" TEXT NOT NULL,
    "itemNumber" TEXT NOT NULL,
    "itemDescription" TEXT NOT NULL,
    "quantity" DECIMAL(18,4),
    "unit" TEXT NOT NULL,

    CONSTRAINT "SalesOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalesOrderLine_documentKey_idx" ON "SalesOrderLine"("documentKey");

-- CreateIndex
CREATE UNIQUE INDEX "SalesOrderLine_batchId_sourceRowNo_key" ON "SalesOrderLine"("batchId", "sourceRowNo");

-- AddForeignKey
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
