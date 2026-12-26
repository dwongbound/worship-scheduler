-- The org's look in the iPhone app: a built-in icon key and an accent colour.
-- Plus the name and line its loading screens show.
-- All nullable; null = the defaults. Additive only.
ALTER TABLE "orgs" ADD COLUMN "appIcon" TEXT;
ALTER TABLE "orgs" ADD COLUMN "brandColor" TEXT;
ALTER TABLE "orgs" ADD COLUMN "appName" TEXT;
ALTER TABLE "orgs" ADD COLUMN "loadingMessage" TEXT;
