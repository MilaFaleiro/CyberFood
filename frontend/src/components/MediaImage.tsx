import { useState } from 'react'
import Icon from './Icon'

type MediaImageProps = {
  src?: string | null
  alt: string
  className?: string
  loading?: 'lazy' | 'eager'
}

export default function MediaImage({ src, alt, className, loading }: MediaImageProps) {
  const [failedSource, setFailedSource] = useState<string | null>(null)

  if (!src || src === failedSource) {
    return (
      <span
        className="media-image-placeholder"
        role={alt ? 'img' : undefined}
        aria-label={alt ? `Imagem indisponível: ${alt}` : undefined}
        aria-hidden={alt ? undefined : true}
      >
        <Icon name="image" />
      </span>
    )
  }

  return <img src={src} alt={alt} className={className} loading={loading} onError={() => setFailedSource(src)} />
}
