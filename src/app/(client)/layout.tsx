import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = {
  title: "Client KYB Portal",
};

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="portal-body">{children}</body>
    </html>
  );
}
