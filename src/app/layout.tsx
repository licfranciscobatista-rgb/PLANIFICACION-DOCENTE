import type { Metadata } from 'next';
import Script from 'next/script';
import ThemeToggle from '@/components/theme-toggle';
import './globals.css';
import './dark-theme.css';
import './components-theme.css';
import './screens-theme.css';
export const metadata: Metadata = {
  title: 'Registro docente',
  description: 'Asistencia, comportamiento y evaluación de Matemática',
};
const themeInitialization = `(()=>{try{const saved=localStorage.getItem('registro-docente-theme');const theme=saved==='light'||saved==='dark'?saved:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=theme;const accent=localStorage.getItem('registro-docente-accent');if(['indigo','sage','cobalt','terracotta','burgundy','violet','mono'].includes(accent))document.documentElement.dataset.accent=accent;const density=localStorage.getItem('registro-docente-density');if(density==='compact'||density==='comfortable')document.documentElement.dataset.density=density}catch{document.documentElement.dataset.theme='light'}})();`;
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" suppressHydrationWarning>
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
