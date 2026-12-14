import { type CSSProperties, memo, useEffect, useEffectEvent, useState } from 'react';

import { cn } from '@/lib/utils';

interface ConfidenceRingProps {
  percentage: number;
  color: string;
  size?: number;
  stroke?: number;
  fontSize?: string;
}

export const ConfidenceRing = memo(function ConfidenceRing({
  percentage,
  color,
  size = 112,
  stroke = 8,
  fontSize = 'text-5xl',
}: ConfidenceRingProps) {
  const [currentPercentage, setCurrentPercentage] = useState(percentage);

  /** Where the last frame left the ring; read without making the effect depend on it. */
  const readCurrentPercentage = useEffectEvent(() => currentPercentage);

  useEffect(() => {
    const from = readCurrentPercentage();
    if (from === percentage) return;

    let start: number | undefined;
    let frame: number;
    const animate = (time: number) => {
      start ??= time;
      const progress = Math.min((time - start) / 1000, 1);
      const easeOut = 1 - Math.pow(1 - progress, 3);
      setCurrentPercentage(progress === 1 ? percentage : from + (percentage - from) * easeOut);
      if (progress < 1) frame = requestAnimationFrame(animate);
    };

    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [percentage]);

  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - currentPercentage * circumference;

  return (
    <div style={{ width: size, height: size }} className='relative'>
      <svg className='h-full w-full -rotate-90 transform overflow-visible'>
        <circle
          cx='50%'
          cy='50%'
          r={radius}
          stroke='currentColor'
          strokeWidth={stroke}
          fill='transparent'
          className='text-zinc-300 dark:text-zinc-800'
        />

        {/* The value ring, drawn smoothly. */}
        <circle
          cx='50%'
          cy='50%'
          r={radius}
          stroke={color}
          strokeWidth={stroke}
          fill='transparent'
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap='round'
          style={{
            filter: `drop-shadow(0 0 4px ${color})`,
          }}
          className='transition-colors duration-300'
        />

        {/* A white beam sweeping around the ring. Its timing lives in CSS: a
              rAF loop would re-render the ring sixty times a second, forever,
              for something no prop can change. */}
        <circle
          cx='50%'
          cy='50%'
          r={radius}
          stroke='white'
          strokeWidth={stroke}
          fill='transparent'
          strokeDasharray={circumference}
          strokeLinecap='round'
          className='animate-ring-beam'
          style={
            {
              filter: `drop-shadow(0 0 4px ${color})`,
              '--circumference': `${circumference}px`,
              '--beam-rest': `${circumference * (1 - percentage)}px`,
            } as CSSProperties
          }
        />
      </svg>

      {/* The tip sits at the end of the value ring. */}
      {currentPercentage > 0 && (
        <div
          className='absolute inset-0 z-content'
          style={{
            transform: `rotate(${currentPercentage * 360}deg)`,
          }}
        >
          <div
            className='absolute left-1/2 -translate-x-1/2 rounded-full bg-white shadow-[0_0_10px_4px_rgba(255,255,255,0.9)]'
            style={{
              width: stroke,
              height: stroke,
              top: 0,
            }}
          />
        </div>
      )}

      <div className='absolute inset-0 flex items-center justify-center'>
        <span className={cn(fontSize, 'font-mono font-bold text-zinc-700 dark:text-zinc-200')}>
          {(currentPercentage * 100).toFixed(0)}
          <span className='text-[0.6em]'>%</span>
        </span>
      </div>
    </div>
  );
});
