-- CreateEnum
CREATE TYPE "SalesStructure" AS ENUM ('AS_SS_SM', 'SS_SS_SM', 'IH_SS_SM', 'AS_IH_SM', 'IH_IH_SM', 'IH_IH_IH');

-- CreateEnum
CREATE TYPE "CommissionType" AS ENUM ('STANDARD', 'SPECIAL');

-- CreateEnum
CREATE TYPE "TpType" AS ENUM ('ONE_TIME', 'RECURRING');

-- AlterEnum
ALTER TYPE "ImportType" ADD VALUE 'MASTER_DATA';

-- CreateTable
CREATE TABLE "CustomerAccount" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "customerNo" TEXT,
    "sinceYear" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAccountVersion" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "channel" "Channel",
    "asCode" TEXT NOT NULL,
    "ssCode" TEXT NOT NULL,
    "smCode" TEXT NOT NULL,
    "structure" "SalesStructure",
    "commissionType" "CommissionType",
    "withTp" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "batchId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerAccountVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelPricelist" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "note" TEXT,
    "batchId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelPricelist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelPricelistItem" (
    "id" UUID NOT NULL,
    "pricelistId" UUID NOT NULL,
    "productCode" TEXT NOT NULL,
    "productKey" TEXT NOT NULL,
    "description" TEXT,
    "packaging" TEXT,
    "litersPerPackage" DECIMAL(18,4),
    "priceEU" DECIMAL(18,4),
    "priceDL" DECIMAL(18,4),
    "priceDR" DECIMAL(18,4),
    "priceTB" DECIMAL(18,4),
    "pricePL" DECIMAL(18,4),
    "priceRM" DECIMAL(18,4),
    "srp" DECIMAL(18,4),

    CONSTRAINT "ChannelPricelistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionRuleVersion" (
    "id" UUID NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "rules" JSONB NOT NULL,
    "note" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionRuleVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TpfAgreement" (
    "id" UUID NOT NULL,
    "tpfNo" TEXT NOT NULL,
    "tpfKey" TEXT NOT NULL,
    "entryDate" DATE,
    "type" "TpType",
    "invoiceNo" TEXT,
    "invoiceDate" DATE,
    "invoiceAmount" DECIMAL(18,4),
    "customerName" TEXT,
    "customerKey" TEXT,
    "notes" TEXT,
    "tpName" TEXT,
    "tpCode" TEXT NOT NULL,
    "amountPerLiter" DECIMAL(18,4),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "batchId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TpfAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpecialCommission" (
    "id" UUID NOT NULL,
    "scCode" TEXT NOT NULL,
    "scKey" TEXT NOT NULL,
    "entryDate" DATE,
    "kind" TEXT,
    "description" TEXT,
    "personName" TEXT,
    "personCode" TEXT NOT NULL,
    "amountPerLiter" DECIMAL(18,4),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "batchId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SpecialCommission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MasterDataRow" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "list" TEXT NOT NULL,
    "sheetRow" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "record" JSONB NOT NULL,
    "changes" JSONB NOT NULL,
    "issues" JSONB NOT NULL,

    CONSTRAINT "MasterDataRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerAccount_nameKey_key" ON "CustomerAccount"("nameKey");

-- CreateIndex
CREATE INDEX "CustomerAccountVersion_asCode_idx" ON "CustomerAccountVersion"("asCode");

-- CreateIndex
CREATE INDEX "CustomerAccountVersion_ssCode_idx" ON "CustomerAccountVersion"("ssCode");

-- CreateIndex
CREATE INDEX "CustomerAccountVersion_smCode_idx" ON "CustomerAccountVersion"("smCode");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerAccountVersion_customerId_effectiveFrom_key" ON "CustomerAccountVersion"("customerId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelPricelist_effectiveFrom_key" ON "ChannelPricelist"("effectiveFrom");

-- CreateIndex
CREATE INDEX "ChannelPricelistItem_productKey_idx" ON "ChannelPricelistItem"("productKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelPricelistItem_pricelistId_productKey_key" ON "ChannelPricelistItem"("pricelistId", "productKey");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionRuleVersion_effectiveFrom_key" ON "CommissionRuleVersion"("effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "TpfAgreement_tpfKey_key" ON "TpfAgreement"("tpfKey");

-- CreateIndex
CREATE INDEX "TpfAgreement_customerKey_idx" ON "TpfAgreement"("customerKey");

-- CreateIndex
CREATE INDEX "TpfAgreement_invoiceNo_idx" ON "TpfAgreement"("invoiceNo");

-- CreateIndex
CREATE UNIQUE INDEX "SpecialCommission_scKey_key" ON "SpecialCommission"("scKey");

-- CreateIndex
CREATE INDEX "MasterDataRow_batchId_list_change_idx" ON "MasterDataRow"("batchId", "list", "change");

-- AddForeignKey
ALTER TABLE "CustomerAccountVersion" ADD CONSTRAINT "CustomerAccountVersion_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CustomerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAccountVersion" ADD CONSTRAINT "CustomerAccountVersion_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelPricelist" ADD CONSTRAINT "ChannelPricelist_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelPricelistItem" ADD CONSTRAINT "ChannelPricelistItem_pricelistId_fkey" FOREIGN KEY ("pricelistId") REFERENCES "ChannelPricelist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TpfAgreement" ADD CONSTRAINT "TpfAgreement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecialCommission" ADD CONSTRAINT "SpecialCommission_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MasterDataRow" ADD CONSTRAINT "MasterDataRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

