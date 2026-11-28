import { useId, useState, type CSSProperties, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from './Icon'
import photo from '../assets/cyberfood-hero.png'

const photoContour = 'M0 1 C.053 .94 .069 .69 .126 .53 C.193 .38 .265 .269 .437 .202 C.618 .129 .831 .135 1 .197'
const compactContour = 'M0 .49 C.17 .44 .23 .34 .41 .23 C.59 .12 .82 .12 1 .21'

// The silhouette uses the photo's own 1536 × 1024 coordinate space so
// the hair stays aligned with the scene at every aspect ratio.
const hairSilhouette = 'M78 139 C74 120 81 106 88 96 C89 79 104 61 120 53 C121 40 145 38 157 44 C157 31 169 14 187 9 C198 3 214 7 227 13 C253 11 275 22 284 45 L293 65 C302 56 311 52 325 56 C335 58 344 64 351 71 C387 64 426 74 455 91 C473 102 489 120 499 140 C521 146 537 172 544 194 C549 224 542 252 529 272 C514 272 494 268 475 278 C459 284 445 290 439 281 C416 273 406 290 396 315 C385 344 381 369 361 382 C330 396 296 414 268 402 C241 415 211 401 188 387 C159 369 147 344 143 324 C132 309 127 285 137 266 L153 240 C131 237 109 225 99 208 C85 191 72 172 74 152 Z'

function HeroPhoto({ className, clip }: { className: string; clip?: string }) {
  return (
    <svg className={className} viewBox="0 0 1536 1024" preserveAspectRatio="xMinYMin slice">
      <image href={photo} width="1536" height="1024" mask={clip} />
    </svg>
  )
}

const benefits = [
  ['bolt', 'Pedidos rápidos'],
  ['map', 'Diversidade gastronômica'],
  ['shield', 'Seguro e confiável'],
  ['star', 'Avaliações reais'],
] as const

export default function HomeHero({ openCount }: { openCount: number | null }) {
  const [query, setQuery] = useState('')
  const photoMask = useId()
  const hairMask = useId()
  const hairFeather = useId()
  const featherFilter = useId()
  const contourGradient = useId()
  const navigate = useNavigate()

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = query.trim()
    navigate(value ? `/food-trucks?${new URLSearchParams({ q: value })}` : '/food-trucks')
  }

  return (
    <section className="home-hero" aria-labelledby="home-title">
      <div className="home-hero-stage">
        <div className="home-hero-art" aria-hidden="true">
          <img className="home-hero-art-blend" src={photo} alt="" />
          <div className="home-hero-art-main" style={{ '--photo-mask': `url(#${photoMask})` } as CSSProperties}>
            <HeroPhoto className="home-hero-photo" />
          </div>
          <svg className="home-hero-contour" viewBox="0 0 1 1" preserveAspectRatio="none" fill="none">
            <defs>
              <filter id={featherFilter} x="-.15" y="-.15" width="1.3" height="1.3" filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox">
                <feGaussianBlur stdDeviation=".007 .010" />
              </filter>
              <mask id={photoMask} x="0" y="0" width="1" height="1" maskUnits="objectBoundingBox" maskContentUnits="objectBoundingBox">
                <path className="home-hero-desktop-path" d={`${photoContour} L1.09 .22 L1.09 1.1 L-.05 1.1 Z`} fill="white" filter={`url(#${featherFilter})`} />
                <path className="home-hero-compact-path" d={`${compactContour} L1.09 .22 L1.09 1.1 L-.05 1.1 L-.05 .49 Z`} fill="white" filter={`url(#${featherFilter})`} />
              </mask>
              <linearGradient id={contourGradient}>
                <stop stopColor="#f6ac58" stopOpacity=".16" />
                <stop offset=".25" stopColor="#ffb560" stopOpacity=".72" />
                <stop offset=".58" stopColor="#f5842d" stopOpacity=".9" />
                <stop offset="1" stopColor="#fbaa63" stopOpacity=".24" />
              </linearGradient>
            </defs>
            <path className="home-hero-desktop-path" d={photoContour} stroke={`url(#${contourGradient})`} strokeWidth="1.65" vectorEffect="non-scaling-stroke" />
            <path className="home-hero-compact-path" d={compactContour} stroke={`url(#${contourGradient})`} strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
          </svg>
          <svg className="home-hero-layer-defs" focusable="false">
            <defs>
              <filter id={hairFeather}><feGaussianBlur stdDeviation="1.4" /></filter>
              <mask id={hairMask} maskUnits="userSpaceOnUse" x="0" y="0" width="1536" height="1024">
                <path d={hairSilhouette} fill="white" filter={`url(#${hairFeather})`} />
              </mask>
            </defs>
          </svg>
          <HeroPhoto className="home-hero-photo home-hero-hair" clip={`url(#${hairMask})`} />
        </div>
        <svg className="home-hero-wave" aria-hidden="true" viewBox="0 0 320 190" fill="none" preserveAspectRatio="none">
          <defs>
            <linearGradient id="hero-wave" x1="23" y1="10" x2="108" y2="192" gradientUnits="userSpaceOnUse">
              <stop offset=".25" stopColor="#ff6100" />
              <stop offset=".65" stopColor="#ff9e3d" />
              <stop offset="1" stopColor="#ffe0c6" stopOpacity=".2" />
            </linearGradient>
          </defs>
          <path d="M0 0C72 13 80 68 128 100c43 29 103 32 192 69v21H0Z" fill="url(#hero-wave)" />
          <path d="M0 106C81 55 147 145 249 167c25 5 48 9 71 13" stroke="#fff0cb" strokeWidth="2" />
        </svg>
        <div className="site-container home-hero-container">
          <div className="home-hero-copy">
            {openCount !== null && (
              <p className="home-hero-status">
                <Icon name="flame" />
                {openCount} {openCount === 1 ? 'food truck aberto' : 'food trucks abertos'} agora
              </p>
            )}
            <h1 id="home-title">Seu próximo <em>sabor</em><br className="home-title-break" /> começa aqui.</h1>
            <p className="home-hero-description">Encontre food trucks, explore novos sabores e faça seu pedido em poucos cliques.</p>
            <form className="home-search" role="search" onSubmit={search}>
              <Icon name="search" />
              <input type="search" aria-label="Buscar food trucks ou pratos" placeholder="Buscar food trucks ou pratos…" value={query} onChange={event => setQuery(event.target.value)} />
              <button type="submit" aria-label="Buscar"><Icon name="arrow" /></button>
            </form>
            <ul className="home-hero-highlights">
              <li><Icon name="truck" /> Retirada no local</li>
              <li><Icon name="shield" /> Compra segura</li>
            </ul>
          </div>
        </div>
      </div>
      <ul className="home-benefits" id="beneficios" aria-label="Benefícios do CyberFood" tabIndex={-1}>
        {benefits.map(([icon, label]) => <li key={icon}><Icon name={icon} /><span>{label}</span></li>)}
      </ul>
    </section>
  )
}
