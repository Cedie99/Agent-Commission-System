-- AlterTable
ALTER TABLE "CollectionReportLine" ADD COLUMN     "carriedFromBatchId" UUID,
ADD COLUMN     "paidBeforeCleared" BOOLEAN NOT NULL DEFAULT false;

