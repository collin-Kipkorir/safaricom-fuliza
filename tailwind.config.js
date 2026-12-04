/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif']
      },
      colors: {
        safaricom: {
          DEFAULT: '#43B02A',
          dark: '#359420',
          forest: '#2E8B57',
          red: '#E2231A',
          light: '#EDF8EB',
          tint: '#F4FBF3',
          border: '#B8E4AE'
        }
      }
    }
  },
  plugins: []
};