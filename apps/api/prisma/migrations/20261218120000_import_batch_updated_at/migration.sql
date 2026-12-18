-- On Vercel, jobs run inside the request that started them; updatedAt lets the API fail uploads cut off by the time limit.
ALTER TABLE "ImportBatch" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
