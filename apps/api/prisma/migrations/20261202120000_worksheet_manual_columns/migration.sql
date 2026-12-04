-- Commission worksheet: Finance's manual columns per report line, and exceptions resolved with a reason.
ALTER TABLE "CollectionReportLine" ADD COLUMN "creditApproved" BOOLEAN,
ADD COLUMN "discountOverrides" JSONB,
ADD COLUMN "srpOverride" DECIMAL(18,4),
ADD COLUMN "noPriceCommission" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "resolvedReason" TEXT,
ADD COLUMN "resolvedById" UUID,
ADD COLUMN "resolvedAt" TIMESTAMP(3);
