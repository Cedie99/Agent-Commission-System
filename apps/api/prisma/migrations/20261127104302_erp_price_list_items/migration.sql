-- AlterEnum
ALTER TYPE "ImportType" ADD VALUE 'PRICELIST';

-- CreateTable
CREATE TABLE "ErpPriceListItem" (
    "id" UUID NOT NULL,
    "priceList" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "itemDescription" TEXT,
    "unit" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "unitPrice" DECIMAL(18,5) NOT NULL,
    "discount1" DECIMAL(18,5) NOT NULL DEFAULT 0,
    "discount2" DECIMAL(18,5) NOT NULL DEFAULT 0,
    "discount3" DECIMAL(18,5) NOT NULL DEFAULT 0,
    "priceBreak" BOOLEAN NOT NULL DEFAULT false,
    "remarks" TEXT,
    "batchId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpPriceListItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpPriceListItem_itemCode_idx" ON "ErpPriceListItem"("itemCode");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPriceListItem_priceList_itemCode_unit_effectiveFrom_key" ON "ErpPriceListItem"("priceList", "itemCode", "unit", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "ErpPriceListItem" ADD CONSTRAINT "ErpPriceListItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
