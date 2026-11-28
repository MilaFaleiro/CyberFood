import MediaImage from './MediaImage'
import { Link } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import type { FoodTruck } from '../lib/types'
import Icon from './Icon'

function Stars({ rating }: { rating: number }) {
  return (
    <span className="truck-card-stars" aria-hidden="true">
      {[1, 2, 3, 4, 5].map(i => (
        <svg key={i} width="12" height="12" viewBox="0 0 24 24" fill={i <= Math.round(rating) ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
      ))}
    </span>
  )
}

export default function FoodTruckCard({ ft }: { ft: FoodTruck }) {
  const { currentUser, isFavorite, toggleFavorite, openAuthModal } = useApp()
  const fav = isFavorite(ft.id)
  const truckPath = `/food-truck/${ft.id}`

  function handleFavorite() {
    if (!currentUser) {
      openAuthModal('login', truckPath)
      return
    }
    toggleFavorite(ft.id)
  }

  return (
    <article className="truck-card">
      <div className="truck-card-media">
        <MediaImage src={ft.image} alt="" loading="lazy" />
        <span className="truck-card-status" data-open={ft.isOpen}>
          {ft.isOpen ? 'Aberto' : 'Fechado'}
        </span>
        <span className="truck-card-time">{ft.prepTime}</span>
      </div>

      <button
        type="button"
        onClick={handleFavorite}
        className="truck-card-favorite"
        aria-pressed={fav}
        aria-label={fav ? `Desfavoritar ${ft.name}` : `Favoritar ${ft.name}`}
      >
        <Icon name="heart" />
      </button>

      <div className="truck-card-body">
        <div className="truck-card-title">
          <h3><Link to={truckPath}>{ft.name}</Link></h3>
          <span className="truck-card-category">{ft.category}</span>
        </div>
        <p className="truck-card-description line-clamp-2">{ft.description}</p>
        <div className="truck-card-meta">
          <div className="truck-card-rating" aria-label={ft.avgRating > 0 ? `Nota ${ft.avgRating.toFixed(1)} de 5, ${ft.totalReviews} avaliações` : 'Sem avaliações'}>
            <Stars rating={ft.avgRating} />
            <strong>{ft.avgRating > 0 ? ft.avgRating.toFixed(1) : '—'}</strong>
            {ft.totalReviews > 0 && <span>({ft.totalReviews})</span>}
          </div>
          <span>{ft.location.split(',')[0]}</span>
        </div>
      </div>
    </article>
  )
}
