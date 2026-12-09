-- AlterTable
ALTER TABLE "CommissionPayout" ADD COLUMN     "collectedFrom" DATE,
ADD COLUMN     "periodEnd" DATE,
ADD COLUMN     "periodStart" DATE;

-- AlterTable
ALTER TABLE "CommissionPayoutShare" ADD COLUMN     "detail" JSONB;

