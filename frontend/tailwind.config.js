/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        noc: {
          bg: "#090d16",
          surface: "#111827",
          panel: "#151e30",
          border: "#233047",
          accent: "#38bdf8",
        },
      },
    },
  },
  plugins: [],
};
