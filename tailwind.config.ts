import type { Config } from "tailwindcss";

// One turn of the full-screen wheel: past the corner, then back onto it.
const WHEEL_CLICK = "cubic-bezier(0.5, 0, 0.2, 1.28)";

const config: Config = {
  // "class" strategy: dark mode is toggled by adding/removing the `dark`
  // class on <html>. See the theme script in app/layout.tsx and the
  // toggle button in components/Navbar.tsx.
  darkMode: "class",
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        // Figtree, loaded by next/font in app/layout.tsx, which puts the family
        // name in `--font-figtree` on <html>. Prepending it to the default sans
        // stack means every existing `font-sans`/unstyled element switches over
        // with no class changes. The rest of the list is Tailwind's own default
        // sans stack, spelled out rather than imported from
        // `tailwindcss/defaultTheme` so there's no dependency on that path
        // surviving; it's the fallback for the moment before the webfont lands.
        sans: [
          "var(--font-figtree)",
          "ui-sans-serif",
          "system-ui",
          "sans-serif",
          '"Apple Color Emoji"',
          '"Segoe UI Emoji"',
          '"Segoe UI Symbol"',
          '"Noto Color Emoji"',
        ],
      },
      colors: {
        // Brand accent. The app is written entirely in `indigo-*` utility
        // classes; we remap that whole palette to the favicon's teal
        // (#3E8A9E at 600) so every button, link, and highlight picks up the
        // brand color without touching individual class names.
        // Each shade reads `--brand-<shade>` first: an org's own accent
        // (Org settings → Customize) sets those on <html> (lib/webAccent.ts).
        // Unset, the fallback is the teal below, so an org that picked no
        // colour looks exactly as before.
        indigo: {
          50: "var(--brand-50, #f1f8f9)",
          100: "var(--brand-100, #dcedf1)",
          200: "var(--brand-200, #bcdce2)",
          300: "var(--brand-300, #8fc4cf)",
          400: "var(--brand-400, #5aa5b5)",
          500: "var(--brand-500, #45909f)",
          600: "var(--brand-600, #3e8a9e)", // favicon teal — primary buttons, today pill, links
          700: "var(--brand-700, #346e7d)", // hover
          800: "var(--brand-800, #2f5a66)",
          900: "var(--brand-900, #2b4c56)",
          950: "var(--brand-950, #182f37)",
        },
      },
      keyframes: {
        // Three dots that "jump" out of phase (LoadingDots).
        jump: {
          "0%, 80%, 100%": { transform: "translateY(0)", opacity: "0.5" },
          "40%": { transform: "translateY(-60%)", opacity: "1" },
        },
        // The tapestry splash (common/TapestryLoadingScreen.tsx): its
        // equalizer bars, the name's soft pulse, the rings behind them.
        equalize: {
          "0%, 100%": { transform: "scaleY(0.35)" },
          "50%": { transform: "scaleY(1)" },
        },
        "pulse-name": {
          "0%, 100%": { opacity: "0.6", transform: "scale(0.99)" },
          "50%": { opacity: "1", transform: "scale(1.015)" },
        },
        radiate: {
          "0%": { transform: "scale(0.6)", opacity: "0.6" },
          "100%": { transform: "scale(1.8)", opacity: "0" },
        },
        // An org's own splash icon breathing gently (LoadingScreen, when the
        // org picked an icon; the default look gets the wheel below).
        breathe: {
          "0%, 100%": { opacity: "0.8", transform: "scale(0.98)" },
          "50%": { opacity: "1", transform: "scale(1.02)" },
        },
        // The Rotaly wheel turning in quarter steps with a short rest after
        // each (RotalySpinner): four steps make the full turn, so the loop
        // never jumps back. Each step eases in and out by itself.
        wheel: {
          "0%": { transform: "rotate(0deg)", animationTimingFunction: "ease-in-out" },
          "18.75%, 25%": { transform: "rotate(90deg)", animationTimingFunction: "ease-in-out" },
          "43.75%, 50%": { transform: "rotate(180deg)", animationTimingFunction: "ease-in-out" },
          "68.75%, 75%": { transform: "rotate(270deg)", animationTimingFunction: "ease-in-out" },
          "93.75%, 100%": { transform: "rotate(360deg)" },
        },
        // The full-screen wheel: the same four steps, each running about four
        // degrees past its corner and clicking back. It is drawn oversized
        // (.wheel-sharp in app/globals.css), so every step also scales it down.
        "wheel-click": {
          "0%": { transform: "rotate(0deg) scale(calc(1 / var(--wheel-oversize)))", animationTimingFunction: WHEEL_CLICK },
          "18%, 25%": { transform: "rotate(90deg) scale(calc(1 / var(--wheel-oversize)))", animationTimingFunction: WHEEL_CLICK },
          "43%, 50%": { transform: "rotate(180deg) scale(calc(1 / var(--wheel-oversize)))", animationTimingFunction: WHEEL_CLICK },
          "68%, 75%": { transform: "rotate(270deg) scale(calc(1 / var(--wheel-oversize)))", animationTimingFunction: WHEEL_CLICK },
          "93%, 100%": { transform: "rotate(360deg) scale(calc(1 / var(--wheel-oversize)))" },
        },
        // Draws a checkmark by animating the SVG stroke into view (the path
        // sets `stroke-dasharray/-dashoffset: 24` so it starts hidden).
        "check-draw": {
          "0%": { strokeDashoffset: "24" },
          "100%": { strokeDashoffset: "0" },
        },
        // A dialog arriving (common/Modal.tsx): one short fade, with nothing
        // moving, so a tap or a drag lands where it was aimed.
        "fade-in": { "0%": { opacity: "0" }, "100%": { opacity: "1" } },
        // A toast rising into place (components/common/Toast.tsx).
        "toast-in": {
          "0%": { opacity: "0", transform: "translateY(0.5rem)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        // A status pill that announces itself over a card and then leaves —
        // the "Copied!"/"Pasted!" flashes on the staged-schedule cards. It
        // pops in quickly, HOLDS long enough to be read, then fades out, so
        // the whole life of it is one animation with no timers to clean up.
        "flash-fade": {
          "0%": { opacity: "0", transform: "translateY(-0.25rem) scale(0.96)" },
          "12%": { opacity: "1", transform: "translateY(0) scale(1)" },
          "70%": { opacity: "1", transform: "translateY(0) scale(1)" },
          "100%": { opacity: "0", transform: "translateY(-0.25rem) scale(0.98)" },
        },
      },
      animation: {
        jump: "jump 1.2s ease-in-out infinite",
        equalize: "equalize 1s ease-in-out infinite",
        "pulse-name": "pulse-name 1.8s ease-in-out infinite",
        radiate: "radiate 2s ease-out infinite",
        breathe: "breathe 2.4s ease-in-out infinite",
        wheel: "wheel 2.4s infinite",
        "wheel-click": "wheel-click 2.8s infinite",
        "check-draw": "check-draw 0.4s ease-out forwards",
        "fade-in": "fade-in 0.14s ease-out",
        "toast-in": "toast-in 0.2s ease-out",
        "flash-fade": "flash-fade 1.2s ease-out forwards",
      },
    },
  },
  plugins: [],
};

export default config;
