/** The app theme (navy and royal blue) for every page here, over the school colours set on the page. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return <div className="app-theme min-h-dvh bg-background text-foreground">{children}</div>;
}
