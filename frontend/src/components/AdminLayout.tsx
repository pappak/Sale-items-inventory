import { Link, useLocation } from 'react-router-dom'
import { LayoutGrid, Share2, Plus, LogOut, Settings } from 'lucide-react'
import type { ReactNode } from 'react'
import { ThemeToggle } from './ThemeToggle'
import { useAuth } from '../lib/auth'

const navItems = [
  { to: '/', label: 'Inventory', icon: LayoutGrid },
  { to: '/share', label: 'Share Links', icon: Share2 },
]

export function AdminLayout({ children }: { children: ReactNode }) {
  const location = useLocation()
  const { authed, logout } = useAuth()

  return (
    <div className="min-h-screen grain">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-ink-800 bg-ink-950/80 backdrop-blur-xl">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between gap-4">
            <Link to="/" className="flex items-center group">
              <img
                src="/catalogia-logo.png"
                alt="Catalogia"
                className="w-[80px] h-auto object-contain"
              />
            </Link>
            <span className="text-[10px] font-mono text-ink-500 border border-ink-700 rounded px-1.5 py-0.5 leading-none">
              v{__APP_VERSION__} [Build {__BUILD_NUMBER__}]
            </span>

            <nav className="flex items-center gap-1">
              {navItems.map((item) => {
                const active =
                  item.to === '/'
                    ? location.pathname === '/' ||
                      location.pathname.startsWith('/items')
                    : location.pathname.startsWith(item.to)
                const Icon = item.icon
                if (item.to === '/share' && !authed) return null
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      active
                        ? 'bg-ink-800 text-ink-50'
                        : 'text-ink-400 hover:text-ink-100 hover:bg-ink-850'
                    }`}
                  >
                    <Icon className="size-4" />
                    <span className="hidden sm:inline">{item.label}</span>
                  </Link>
                )
              })}
              <ThemeToggle />
              {authed ? (
                <>
                  <div className="ml-2 flex items-center gap-1.5 rounded-lg border border-teal-500/30 bg-teal-500/10 px-2.5 py-1.5 text-xs font-semibold text-teal-400 tracking-wide">
                    <Settings className="size-3.5" />
                    <span>Admin</span>
                  </div>
                  <Link
                    to="/items/new"
                    className="ml-1 flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-sm font-semibold text-ink-950 hover:bg-teal-400 transition-colors"
                  >
                    <Plus className="size-4" />
                    <span className="hidden sm:inline">Add Item</span>
                  </Link>
                  <button
                    onClick={logout}
                    className="ml-1 flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-ink-400 hover:text-ink-100 hover:bg-ink-850 transition-colors"
                    title="Sign out"
                  >
                    <LogOut className="size-4" />
                    <span className="hidden sm:inline">Sign Out</span>
                  </button>
                </>
              ) : (
                <Link
                  to="/login"
                  className="ml-2 flex items-center justify-center rounded-lg p-2 text-ink-500 hover:text-ink-300 hover:bg-ink-850 transition-colors"
                  title="Sign in"
                >
                  <Settings className="size-5" />
                </Link>
              )}
            </nav>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        {children}
      </main>

      {/* Contact footer */}
      <footer className="border-t border-ink-800 bg-ink-950/60 backdrop-blur-sm mt-8">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-5">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-ink-400">
            {/* Left: availability note */}
            <p className="text-ink-500 text-xs">All items available for local pickup · Prices firm unless noted</p>

            {/* Right: contact details */}
            <div className="flex flex-wrap items-center justify-center sm:justify-end gap-x-5 gap-y-1.5">
              <span className="flex items-center gap-1.5">
                <svg className="size-3.5 text-teal-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                Cloverdale, Surrey BC
              </span>
              <span className="flex items-center gap-1.5">
                <svg className="size-3.5 text-teal-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                </svg>
                <span>Text only · <a href="sms:6045827612" className="text-teal-400 hover:text-teal-300 font-medium transition-colors">(604) 582-7612</a></span>
              </span>
              <span className="flex items-center gap-1.5">
                <svg className="size-3.5 text-teal-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
                <a href="mailto:hello@catalogia.ca" className="text-teal-400 hover:text-teal-300 font-medium transition-colors">hello@catalogia.ca</a>
              </span>
              <span className="flex items-center gap-1.5">
                <svg className="size-3.5 text-teal-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
                </svg>
                Cash · e-Transfer
              </span>
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}
