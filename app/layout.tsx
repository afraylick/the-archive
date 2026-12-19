import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "the archive",
  description: "the archive",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className="h-full antialiased dark bg-background"
    >
      <body className="min-h-full flex flex-col bg-background text-foreground">{children}</body>
    </html>
  );
}
