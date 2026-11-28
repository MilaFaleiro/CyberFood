import { useEffect } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import Header from '../components/Header'
import Brand from '../components/Brand'

export default function PublicLayout() {
  const { pathname, hash } = useLocation()
  const isCatalog = pathname === '/' || pathname === '/food-trucks'

  useEffect(() => {
    if (!isCatalog && !hash) window.scrollTo({ top: 0, behavior: 'instant' })
  }, [pathname, hash, isCatalog])

  return (
    <div className="site-public-layout min-h-screen flex flex-col" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <Header />
      <main className={isCatalog ? "flex-1" : "app-interior flex-1"}>
        <Outlet />
      </main>
      <footer className="site-footer">
        <div className="site-container site-footer-inner">
          <div className="site-footer-brand">
            <Brand />
            <p>Plataforma de food trucks • Retirada no local</p>
          </div>
          <p className="site-footer-copyright">© 2025 CyberFood. Todos os direitos reservados.</p>
        </div>
      </footer>
    </div>
  )
}
