import type { ReactNode } from 'react'

const paths = {
  home: <path d="m2 11 10-9 10 9M5 9v12h5v-7h4v7h5V9" />,
  search: <><circle cx="10.8" cy="10.8" r="7.3" /><path d="m16.2 16.2 4.8 4.8" /></>,
  heart: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1 7.8 7.8 8.8-8.8a5.5 5.5 0 0 0 0-7.8Z" />,
  shield: <><path d="M12 22s8-3.8 8-10V5l-8-3-8 3v7c0 6.2 8 10 8 10Z" /><path d="m9 12 2 2 4-4" /></>,
  user: <><circle cx="12" cy="7" r="3.5" /><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1Z" /></>,
  sun: <><circle cx="12" cy="12" r="4.8" fill="currentColor" /><path d="M12 1.5v3m0 15v3M1.5 12h3m15 0h3M4.6 4.6l2 2m10.8 10.8 2 2m0-14.8-2 2M6.6 17.4l-2 2" /></>,
  moon: <path d="M20.9 13.2A9 9 0 0 1 10.8 3.1a9 9 0 1 0 10.1 10.1Z" />,
  flame: <path fill="currentColor" stroke="none" d="M12.5 1C13 5.2 8 6.3 8.5 10.6c-1.5-.6-2.2-1.9-2.1-3.5C1.4 12.2 2.7 21.7 10 22c-2.7-2.4-.5-5.3 1.5-7.1-.3 2.1 1.9 2.9 1.8 4.7 1-.8 1.4-1.8 1.2-3 2.3 2.1 1.9 4.1.5 5.3C23 20.3 22.2 9.4 17 6.8c.7 2.3-.3 3.7-1.4 4.4.8-4.4-.7-7.7-3.1-10.2Z" />,
  truck: <><path d="M3 17H1m1-8h3m-4 4h3m1-7h10v11H5m10-9h3l4 5v4h-2m-5 0h1" /><circle cx="7" cy="18" r="2.3" /><circle cx="18" cy="18" r="2.3" /></>,
  bolt: <path fill="currentColor" stroke="none" d="M14 1 3 14h8l-1 9 11-13h-8Z" />,
  map: <><path d="m2 5 6-3 8 3 6-3v17l-6 3-8-3-6 3Z" /><path d="M8 2v17m8-14v17" /></>,
  star: <path fill="currentColor" stroke="none" d="m12 1 3.4 6.9 7.6 1.1-5.5 5.4 1.3 7.6-6.8-3.6L5.2 22l1.3-7.6L1 9l7.6-1.1Z" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="9" r="1.5" /><path d="m4 17 5-4 3 2 4-4 4 4" /></>,
  arrow: <path d="M4 12h15m-7-7 7 7-7 7" />,
} satisfies Record<string, ReactNode>

export default function Icon({ name, className }: { name: keyof typeof paths; className?: string }) {
  return (
    <svg aria-hidden="true" className={className} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  )
}
