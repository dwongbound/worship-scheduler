// The product's name, in ONE place: every page, message and calendar entry
// that names the app reads it from here, so a rename is this line plus the
// artwork.
//
// The artwork can't live here (an image import has to be written where it's
// used), so it's two more lines: the logo in components/Logo.tsx and the
// favicon/home-screen icon in lib/brandMark.ts. The name is drawn as text by
// components/Wordmark.tsx. The iPhone app carries its own copy
// (ios/project.yml's display name, Branding.defaultAppName).
export const APP_NAME = "TapWorship";
