-- Who asked, so one person can't use up the org's assistant messages.
-- Additive only.
ALTER TABLE "ai_runs" ADD COLUMN "userId" TEXT;

CREATE INDEX "ai_runs_userId_createdAt_idx" ON "ai_runs"("userId", "createdAt");

ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
