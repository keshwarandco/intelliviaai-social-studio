import type { Metadata } from 'next';
import React from 'react';
import { WorkspaceProvider } from '../lib/workspace-context';
import './globals.css';

export const metadata: Metadata = {
  title: 'IntelliviaAI Social Studio',
  description: 'Multi-tenant AI Brand Marketing, Social Publishing & Compliance Studio',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <WorkspaceProvider>{children}</WorkspaceProvider>
      </body>
    </html>
  );
}
