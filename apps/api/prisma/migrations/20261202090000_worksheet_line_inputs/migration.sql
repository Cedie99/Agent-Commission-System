-- Commission worksheet inputs Finance picks per report line (TPF no., SC code).
ALTER TABLE "CollectionReportLine" ADD COLUMN "tpfNo" TEXT,
ADD COLUMN "scCode" TEXT;
