-- CreateTable
CREATE TABLE "SrpReference" (
    "id" UUID NOT NULL,
    "itemCode" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "itemDescription" TEXT,
    "referenceCode" TEXT NOT NULL,
    "referenceKey" TEXT NOT NULL,
    "referenceDescription" TEXT,
    "effectiveFrom" DATE NOT NULL,
    "note" TEXT,
    "createdById" UUID,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SrpReference_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SrpReference_referenceKey_idx" ON "SrpReference"("referenceKey");

-- CreateIndex
CREATE UNIQUE INDEX "SrpReference_itemKey_effectiveFrom_key" ON "SrpReference"("itemKey", "effectiveFrom");
