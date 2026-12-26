-- Indexes for the reads every page load makes: my blocks, my seats, and the
-- seats waiting on someone (open covers, approvals). Plus a request's blocks,
-- which deleting the request has to find. Additive only.
CREATE INDEX "assignments_userId_idx" ON "assignments"("userId");
CREATE INDEX "assignments_status_idx" ON "assignments"("status");
CREATE INDEX "unavailability_userId_idx" ON "unavailability"("userId");
CREATE INDEX "unavailability_requestId_idx" ON "unavailability"("requestId");
