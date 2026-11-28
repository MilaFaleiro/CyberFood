import { useState, useRef, useEffect } from 'react'
import { Link, NavLink, useNavigate, useLocation } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import Brand from './Brand'
import Icon from './Icon'

export default function Header() {
  const { currentUser, logout, openAuthModal, cart, toggleTheme, theme } = useApp()
  const navigate = useNavigate()
  const location = useLocation()
  const [loginOpen, setLoginOpen] = useState(false)
  const [userOpen, setUserOpen] = useState(false)
  const landing = location.pathname === '/' && !new URLSearchParams(location.search).get('q') && currentUser?.type !== 'owner'
  const loginRef = useRef<HTMLDivElement>(null)
  const userRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handler(e: PointerEvent) {
      if (loginRef.current && !loginRef.current.contains(e.target as Node)) setLoginOpen(false)
      if (userRef.current && !userRef.current.contains(e.target as Node)) setUserOpen(false)
    }
    function closeMenus(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setLoginOpen(false)
      setUserOpen(false)
    }

    document.addEventListener('pointerdown', handler)
    document.addEventListener('keydown', closeMenus)
    return () => {
      document.removeEventListener('pointerdown', handler)
      document.removeEventListener('keydown', closeMenus)
    }
  }, [])

  const cartCount = cart.items.reduce((s, i) => s + i.quantity, 0)

  const handleLogout = () => {
    logout()
    setUserOpen(false)
    navigate('/')
  }

  return (
    <header className={`site-header ${landing ? 'site-header-landing' : ''}`}>
      <div className="site-container site-header-inner">
        <Link to="/" className="site-brand"><Brand /></Link>

        <nav className="site-nav" aria-label="Navegação principal">
          <NavLink to="/" end className="site-nav-link">
            <Icon name="home" /> Início
          </NavLink>
          <NavLink to="/food-trucks" className="site-nav-link">
            <Icon name="search" /> Food Trucks
          </NavLink>
          {currentUser?.type === 'client' && (
            <NavLink to="/client/favorites" className="site-nav-link">
              <Icon name="heart" /> Favoritos
            </NavLink>
          )}
          {!currentUser && (
            <button type="button" className="site-nav-link" onClick={() => openAuthModal('login', '/client/favorites')}>
              <Icon name="heart" /> Favoritos
            </button>
          )}
        </nav>

        <div className="site-header-actions">
          <button type="button" onClick={toggleTheme} className="site-theme-button" aria-label={theme === 'light' ? 'Ativar tema escuro' : 'Ativar tema claro'}>
            <Icon name={theme === 'light' ? 'sun' : 'moon'} />
          </button>

          {/* Cart */}
          {currentUser?.type === 'client' && (
            <Link
              to="/client/cart"
              className="relative w-9 h-9 rounded-lg flex items-center justify-center transition-all hover:bg-[var(--surface)]"
              style={{ color: 'var(--text)' }}
              aria-label="Carrinho"
            >
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
                <line x1="3" x2="21" y1="6" y2="6" />
                <path d="M16 10a4 4 0 0 1-8 0" />
              </svg>
              {cartCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full text-white text-[10px] font-bold flex items-center justify-center" style={{ background: 'var(--primary)' }}>
                  {cartCount > 9 ? '9+' : cartCount}
                </span>
              )}
            </Link>
          )}

          {/* Logged-in user */}
          {currentUser ? (
            <div className="relative" ref={userRef}>
              <button
                type="button"
                aria-expanded={userOpen}
                onClick={() => setUserOpen(o => !o)}
                className="flex items-center gap-2 px-2 py-1.5 rounded-lg transition-all hover:bg-[var(--surface)]"
              >
                <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white" style={{ background: 'var(--primary)' }}>
                  {currentUser.name[0]?.toUpperCase()}
                </div>
                <span className="hidden sm:block text-sm font-medium" style={{ color: 'var(--text)' }}>
                  {currentUser.name.split(' ')[0]}
                </span>
                <svg width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" style={{ color: 'var(--text-muted)' }}>
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {userOpen && (
                <div className="absolute right-0 top-full mt-2 w-52 rounded-xl py-1 z-50" style={{ background: 'var(--card)', border: '1px solid var(--border)', boxShadow: 'var(--shadow-lg)' }}>
                  <div className="px-4 py-2 border-b" style={{ borderColor: 'var(--border)' }}>
                    <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>{currentUser.name}</p>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{currentUser.email}</p>
                  </div>
                  {currentUser.type === 'client' ? (
                    <>
                      <MenuItem to="/client" label="Início" onClick={() => setUserOpen(false)} />
                      <MenuItem to="/client/orders" label="Meus Pedidos" onClick={() => setUserOpen(false)} />
                      <MenuItem to="/client/favorites" label="Favoritos" onClick={() => setUserOpen(false)} />
                      <MenuItem to="/client/profile" label="Perfil" onClick={() => setUserOpen(false)} />
                    </>
                  ) : (
                    <MenuItem to="/manage" label="Painel de Gestão" onClick={() => setUserOpen(false)} />
                  )}
                  <div className="border-t mt-1 pt-1" style={{ borderColor: 'var(--border)' }}>
                    <button
                      onClick={handleLogout}
                      className="w-full text-left px-4 py-2 text-sm transition-all hover:bg-[var(--surface)]"
                      style={{ color: 'var(--error)' }}
                    >
                      Sair
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="relative" ref={loginRef}>
              <button type="button" onClick={() => setLoginOpen(open => !open)} aria-expanded={loginOpen} className="site-login-button">
                <Icon name="user" /> Entrar
              </button>
              {loginOpen && (
                <div className="absolute right-0 top-full mt-2 w-48 rounded-xl py-2 z-50" style={{ background: 'var(--card)', border: '1px solid var(--border)', boxShadow: 'var(--shadow-lg)' }}>
                  <p className="px-4 py-1 text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Entrar como</p>
                  <button
                    onClick={() => { setLoginOpen(false); openAuthModal('login') }}
                    className="w-full text-left px-4 py-2.5 text-sm font-medium transition-all hover:bg-[var(--surface)]"
                    style={{ color: 'var(--text)' }}
                  >
                    Cliente
                  </button>
                  <button
                    onClick={() => { setLoginOpen(false); openAuthModal('login') }}
                    className="w-full text-left px-4 py-2.5 text-sm font-medium transition-all hover:bg-[var(--surface)]"
                    style={{ color: 'var(--text)' }}
                  >
                    Food Truck
                  </button>
                  <div className="border-t mx-4 my-1" style={{ borderColor: 'var(--border)' }} />
                  <button
                    onClick={() => { setLoginOpen(false); openAuthModal('register-client') }}
                    className="w-full text-left px-4 py-2.5 text-sm transition-all hover:bg-[var(--surface)]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Criar conta
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  )
}

function MenuItem({ to, label, onClick }: { to: string; label: string; onClick: () => void }) {
  return (
    <Link
      to={to}
      onClick={onClick}
      className="block px-4 py-2 text-sm transition-all hover:bg-[var(--surface)]"
      style={{ color: 'var(--text)' }}
    >
      {label}
    </Link>
  )
}
