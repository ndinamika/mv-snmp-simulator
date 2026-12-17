/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', "ui-sans-serif", "system-ui", "-apple-system", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      colors: {
        noc: {
          canvas: "#090c12",
          rail: "#0d1119",
          surface: "#121722",
          inset: "#0a0e16",
          hover: "#182030",
          border: "#1f293b",
          accent: "#38bdf8",
        },
      },
    },
  },
  plugins: [],
};
