import type { Metadata } from 'next';
import { DM_Sans, Manrope } from 'next/font/google';
import Script from 'next/script';
import ThemeToggle from '@/components/theme-toggle';
import './globals.css';
import './dark-theme.css';
import './components-theme.css';
import './screens-theme.css';
import './features.css';
// Fuentes servidas desde el propio sitio: variables, un archivo por familia para todos los grosores.
const dmSans = DM_Sans({ subsets: ['latin'], display: 'swap', variable: '--font-dm-sans' });
const manrope = Manrope({ subsets: ['latin'], display: 'swap', variable: '--font-manrope' });
export const metadata: Metadata = {
  title: 'Registro docente',
  description: 'Asistencia, comportamiento y evaluación de Matemática',
};
const themeInitialization = `(()=>{try{const saved=localStorage.getItem('registro-docente-theme');const theme=saved==='light'||saved==='dark'?saved:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=theme;const accent=localStorage.getItem('registro-docente-accent');if(['indigo','sage','cobalt','terracotta','burgundy','violet','mono'].includes(accent))document.documentElement.dataset.accent=accent;const density=localStorage.getItem('registro-docente-density');if(density==='compact'||density==='comfortable')document.documentElement.dataset.density=density}catch{document.documentElement.dataset.theme='light'}})();`;
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={`${dmSans.variable} ${manrope.variable}`} suppressHydrationWarning>
      <body>
        {children}
        <ThemeToggle />
        <Script id="theme-initialization" strategy="beforeInteractive">
          {themeInitialization}
        </Script>
      </body>
    </html>
  );
}
