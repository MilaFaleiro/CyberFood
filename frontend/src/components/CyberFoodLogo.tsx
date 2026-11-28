interface CyberFoodLogoProps { size?: number; inverse?: boolean }

export function CyberFoodLogo({ size = 36, inverse = false }: CyberFoodLogoProps) {
  return (
    <span className={`brand-logo${inverse ? ' brand-logo-inverse' : ''}`} style={{ height: size }}>
      <img className="brand-logo-light" src="/logo-cyberfood.png" alt="CyberFood" width={1967} height={343} />
      <img className="brand-logo-dark" src="/logo-cyberfood-dark.png" alt="CyberFood" width={1967} height={343} />
    </span>
  )
}
