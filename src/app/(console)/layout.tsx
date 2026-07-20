import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = {
  title: "Conduct KYB Agent",
  description: "Manifest-validated KYB agent console",
};

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
