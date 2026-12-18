-- CreateTable
CREATE TABLE "ErpSalesman" (
    "code" TEXT NOT NULL,
    "asName" TEXT NOT NULL,
    "ssName" TEXT NOT NULL,
    "smName" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "batchId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpSalesman_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "ErpAgentName" (
    "name" TEXT NOT NULL,
    "agentCode" TEXT NOT NULL,
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpAgentName_pkey" PRIMARY KEY ("name")
);

-- AddForeignKey
ALTER TABLE "ErpSalesman" ADD CONSTRAINT "ErpSalesman_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
