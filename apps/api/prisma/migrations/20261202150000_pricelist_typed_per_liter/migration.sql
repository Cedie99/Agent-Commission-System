-- Prices per liter Finance typed in the Pricelist sheet where the package price is blank.
ALTER TABLE "ChannelPricelistItem" ADD COLUMN "perLiterTyped" JSONB;
