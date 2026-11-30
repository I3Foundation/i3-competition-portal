import './globals.css';

export const metadata = { title: 'I³ Portal' };
export const dynamic = 'force-dynamic';

/**
 * The document shell only. The header lives in the route group layouts:
 * (app) for signed-in pages, (public) for sign-in and the opt-out page.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
