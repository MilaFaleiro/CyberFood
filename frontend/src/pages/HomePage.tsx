import { useEffect, useState, useMemo } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import FoodTruckCard from '../components/FoodTruckCard'
import HomeHero from '../components/HomeHero'

const CATEGORIES = ['Todos', 'Hambúrgueres', 'Mexicana', 'Pizza', 'Asiática', 'Sobremesas', 'Brasileira', 'Outros']

export default function HomePage() {
  const { foodTrucks, products, currentUser, ready } = useApp()
  const { pathname, hash } = useLocation()
  const [searchParams] = useSearchParams()
  const [category, setCategory] = useState('Todos')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const urlQuery = searchParams.get('q') ?? ''
  const [search, setSearch] = useState(urlQuery)
  const showHero = pathname === '/' && !urlQuery && currentUser?.type !== 'owner'

  useEffect(() => setSearch(urlQuery), [pathname, urlQuery])

  useEffect(() => {
    if (!hash) {
      window.scrollTo({ top: 0, behavior: 'instant' })
      return
    }
    const section = document.getElementById(hash.slice(1))
    section?.scrollIntoView()
    section?.focus({ preventScroll: true })
  }, [pathname, urlQuery, hash, showHero])

  const filtered = useMemo(() => {
    const query = normalize(search.trim())
    const matchedMenus = new Set(query
      ? products.filter(product => product.available && [product.name, product.category, product.description]
        .some(value => normalize(value).includes(query))).map(product => product.foodTruckId)
      : [])

    return foodTrucks.filter(truck =>
      (category === 'Todos' || truck.category === category) &&
      (!onlyOpen || truck.isOpen) &&
      (!query || matchedMenus.has(truck.id) || [truck.name, truck.category, truck.description]
        .some(value => normalize(value).includes(query)))
    )
  }, [foodTrucks, products, search, category, onlyOpen])

  return (
    <>
      {showHero && <HomeHero openCount={ready ? foodTrucks.filter(truck => truck.isOpen).length : null} />}

      {/* Discovery section */}
      <section id="discovery" className="home-discovery" aria-labelledby="discovery-title">
        <div className="site-container">
          {/* Section header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
            <div>
              <h2 id="discovery-title" className="text-3xl font-extrabold" style={{ fontFamily: 'Plus Jakarta Sans, sans-serif', color: 'var(--text)' }}>
                Explore os Food Trucks
              </h2>
              <p className="text-sm mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {ready ? `${filtered.length} food truck${filtered.length === 1 ? ' encontrado' : 's encontrados'}` : 'Carregando catálogo…'}
              </p>
            </div>

            {/* Filters */}
            <div className="home-discovery-filters">
              <label className="home-open-filter">
                <input type="checkbox" checked={onlyOpen} onChange={event => setOnlyOpen(event.target.checked)} className="accent-orange-600 size-4" />
                Apenas abertos
              </label>

              {/* Search */}
              <div className="home-catalog-search relative">
                <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
                </svg>
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  type="search"
                  aria-label="Buscar food trucks ou pratos"
                  placeholder="Buscar..."
                  className="pl-8 pr-3 rounded-full text-sm w-40"
                />
              </div>
            </div>
          </div>

          {/* Category chips */}
          <div className="home-category-filters" role="group" aria-label="Categorias de comida">
            {CATEGORIES.map(cat => (
              <button
                key={cat}
                aria-pressed={category === cat}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Grid */}
          {ready && (filtered.length === 0 ? (
            <div className="text-center py-20">
              <h3 className="text-lg font-semibold mb-1" style={{ color: 'var(--text)' }}>Nenhum food truck encontrado</h3>
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Tente ajustar os filtros ou a busca.</p>
            </div>
          ) : (
            <div className="home-truck-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {filtered.map(ft => (
                <FoodTruckCard key={ft.id} ft={ft} />
              ))}
            </div>
          ))}
        </div>
      </section>
    </>
  )
}

function normalize(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR')
}
