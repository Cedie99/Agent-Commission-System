-- AlterEnum
BEGIN;
CREATE TYPE "RunStatus_new" AS ENUM ('QUEUED', 'COMPUTING', 'FAILED', 'DRAFT', 'LOCKED');
ALTER TABLE "ComputeRun" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "ComputeRun" ALTER COLUMN "status" TYPE "RunStatus_new" USING ("status"::text::"RunStatus_new");
ALTER TYPE "RunStatus" RENAME TO "RunStatus_old";
ALTER TYPE "RunStatus_new" RENAME TO "RunStatus";
DROP TYPE "RunStatus_old";
ALTER TABLE "ComputeRun" ALTER COLUMN "status" SET DEFAULT 'QUEUED';
COMMIT;

-- AlterTable
ALTER TABLE "ComputeRun" DROP COLUMN "approvedAt",
DROP COLUMN "approvedById",
DROP COLUMN "submittedAt",
DROP COLUMN "submittedById";
