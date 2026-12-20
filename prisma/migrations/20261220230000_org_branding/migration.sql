-- The org's look in the iPhone app: a built-in icon key and an accent colour.
-- Both nullable; null = the defaults. Additive only.
ALTER TABLE "orgs" ADD COLUMN "appIcon" TEXT;
ALTER TABLE "orgs" ADD COLUMN "brandColor" TEXT;
