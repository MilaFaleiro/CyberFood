import React from "react";

interface FoodTruckIconProps {
  className?: string;
  size?: number;
}

export const FoodTruckIcon: React.FC<FoodTruckIconProps> = ({
  className = "",
  size = 28,
}) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 48"
      width={size}
      height={size}
      fill="none"
      stroke="url(#cyberfoodTruckGrad)"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Ícone Food Truck CyberFood"
      className={className}
    >
      <defs>
        <linearGradient id="cyberfoodTruckGrad" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#f288e8" />
          <stop offset="50%" stopColor="#c374f2" />
          <stop offset="100%" stopColor="#9855f7" />
        </linearGradient>
      </defs>

      <path d="M5 10a3 3 0 0 1 3-3h32a3 3 0 0 1 3 3v26H19.5" />
      <path d="M5 10v16" />
      <path d="M5 31v3a2 2 0 0 0 2 2h4.5" />
      <line x1="25.5" y1="36" x2="43" y2="36" />

      <rect x="10.5" y="12.5" width="26" height="17" rx="3.5" />
      <path d="M11 12.5v3.5a3.25 3.25 0 0 0 6.5 0v-3.5m0 3.5a3.25 3.25 0 0 0 6.5 0v-3.5m0 3.5a3.25 3.25 0 0 0 6.5 0v-3.5m0 3.5a3.25 3.25 0 0 0 5.5-1.5" />
      <line x1="14.5" y1="25.5" x2="17" y2="25.5" />
      <line x1="21" y1="25.5" x2="32.5" y2="25.5" />

      <path d="M43 16.5h7.5l6.5 10.5v9h-3" />
      <path d="M48 19.5h2.5l3.2 5.5H48v-5.5z" />
      <line x1="47.5" y1="27.5" x2="50.5" y2="27.5" />
      <line x1="54" y1="31.5" x2="57" y2="31.5" />

      <circle cx="15.5" cy="36" r="5" />
      <circle cx="15.5" cy="36" r="1.2" fill="url(#cyberfoodTruckGrad)" stroke="none" />

      <circle cx="48.5" cy="36" r="5" />
      <circle cx="48.5" cy="36" r="1.2" fill="url(#cyberfoodTruckGrad)" stroke="none" />
    </svg>
  );
};
