'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  Filter,
  GitBranch,
  Globe,
  Inbox,
  LayoutDashboard,
  Layers,
  LogIn,
  LogOut,
  Megaphone,
  Menu,
  Palette,
  Plug,
  Rocket,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useWorkspace } from '../../lib/workspace-context';
import { WorkspaceSwitcher } from '../workspace-switcher/workspace-switcher';

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/onboarding', label: 'Onboarding', icon: Rocket },
  { href: '/brand-kit', label: 'Brand Kit', icon: Palette },
  { href: '/catalog', label: 'Catalog', icon: Layers },
  { href: '/studio', label: 'AI Studio', icon: Sparkles },
  { href: '/ads', label: 'Paid Ads', icon: Megaphone },
  { href: '/inbox', label: 'Inbox', icon: Inbox },
  { href: '/journeys', label: 'Journeys', icon: GitBranch },
  { href: '/funnels', label: 'Funnels', icon: Filter },
  { href: '/seo', label: 'SEO', icon: Globe },
  { href: '/attribution', label: 'Attribution', icon: BarChart3 },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
  { href: '/approvals', label: 'Approvals', icon: CheckCircle2 },
  { href: '/integrations', label: 'Integrations', icon: Plug },
  { href: '/billing', label: 'Billing', icon: CreditCard },
  { href: '/compliance', label: 'Compliance', icon: ShieldCheck },
] as const;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { authenticated, logout } = useWorkspace();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <aside
        className={`${
          mobileOpen ? 'fixed inset-y-0 left-0 z-40 flex' : 'hidden'
        } w-64 flex-col border-r border-slate-200 bg-slate-950 text-slate-100 lg:flex`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-800 px-5">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-sky-500 text-xs font-bold text-slate-950">
              IA
            </span>
            <span className="text-sm">IntelliviaAI Studio</span>
          </Link>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-800 p-4 text-xs text-slate-400">
          {authenticated ? (
            <button
              type="button"
              onClick={() => void logout()}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-700 px-3 py-2 font-medium text-slate-200 hover:bg-slate-900"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          ) : (
            <Link
              href="/login"
              className="flex w-full items-center justify-center gap-2 rounded-md bg-sky-600 px-3 py-2 font-medium text-white hover:bg-sky-500"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In / Connect API
            </Link>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2 lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
              className="rounded-md border border-slate-200 p-2 text-slate-700 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="text-xs font-medium uppercase tracking-wider text-slate-500">
              app.intelliviaai.com
            </span>
          </div>
          <WorkspaceSwitcher />
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
