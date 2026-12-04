-- Commission worksheet: the credit memo deduction Finance enters per report line (pesos off total sales).
ALTER TABLE "CollectionReportLine" ADD COLUMN "cmDeduction" DECIMAL(18,4);
