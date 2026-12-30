/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: {
          950: "#09090b",
          900: "#111115",
          850: "#18181f",
          800: "#22222b",
        },
        spotify: "#1db954",
      },
    },
  },
  plugins: [],
};
