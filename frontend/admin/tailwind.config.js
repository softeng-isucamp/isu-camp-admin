export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // The Map Editor's Tailwind reds resolve to the portal's one danger family (see --danger in styles.css).
        red: {
          50: "#fdf0f0",
          100: "#fbe3e3",
          200: "#f3caca",
          300: "#eaa9a9",
          400: "#dd7a7a",
          500: "#d04545",
          600: "#c53030",
          700: "#a82727",
          800: "#8d2a2a",
          900: "#6f1f1f",
        },
        isu: {
          green: "#005931",
          "green-2": "#0c7441",
          mint: "#d6ede0",
          background: "#f4f7f5",
          surface: "#ffffff",
          muted: "#64716a",
          border: "#dbe5df",
          danger: "#c53030",
        },
      },
      borderRadius: {
        card: "24px",
        control: "12px",
      },
      fontFamily: {
        sans: ["Hanken Grotesk", "sans-serif"],
      },
    },
  },
  plugins: [],
};
