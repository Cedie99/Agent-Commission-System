-- Committed imports and locked compute runs can now be deleted (explicit product decision).
-- This removes the DB-level immutability guard for ComputeRun/ComputeResultLine/CommissionComponent
-- and makes the FKs cascade so a delete doesn't just fail on a foreign key error.
-- AuditLog stays append-only: a delete is still recorded, it just can't show the deleted content.

DROP TRIGGER IF EXISTS compute_run_locked_guard ON "ComputeRun";
DROP TRIGGER IF EXISTS compute_result_line_locked_guard ON "ComputeResultLine";
DROP TRIGGER IF EXISTS commission_component_locked_guard ON "CommissionComponent";
DROP FUNCTION IF EXISTS ocs_guard_locked_run();
DROP FUNCTION IF EXISTS ocs_guard_locked_result_line();
DROP FUNCTION IF EXISTS ocs_guard_locked_component();

-- DropForeignKey
ALTER TABLE "Collection" DROP CONSTRAINT "Collection_batchId_fkey";

-- DropForeignKey
ALTER TABLE "ComputeResultLine" DROP CONSTRAINT "ComputeResultLine_salesInvoiceLineId_fkey";

-- DropForeignKey
ALTER TABLE "SalesInvoiceLine" DROP CONSTRAINT "SalesInvoiceLine_batchId_fkey";

-- AddForeignKey
ALTER TABLE "SalesInvoiceLine" ADD CONSTRAINT "SalesInvoiceLine_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComputeResultLine" ADD CONSTRAINT "ComputeResultLine_salesInvoiceLineId_fkey" FOREIGN KEY ("salesInvoiceLineId") REFERENCES "SalesInvoiceLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
