import logo from '../assets/cyberfood-logo.png'

export default function Brand() {
  return (
    <span className="site-logo">
      <img src={logo} alt="CyberFood" />
      <img className="site-logo-light-lettering" src={logo} alt="" aria-hidden="true" />
    </span>
  )
}
