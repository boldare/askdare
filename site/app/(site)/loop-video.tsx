'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A short muted loop made by tools/recording. It plays while it is on screen, unless the visitor
 * asked for reduced motion; then it waits on the poster, with the player's controls.
 */
export function LoopVideo(props: {
  readonly src: string;
  readonly poster: string;
  readonly width: number;
  readonly height: number;
  readonly label: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [still, setStill] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    const apply = () => {
      setStill(query.matches);
      if (query.matches || !visible) element.pause();
      else void element.play().catch(() => {});
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      apply();
    });
    observer.observe(element);
    query.addEventListener('change', apply);
    return () => {
      observer.disconnect();
      query.removeEventListener('change', apply);
    };
  }, []);

  return (
    <video
      ref={video}
      src={props.src}
      poster={props.poster}
      width={props.width}
      height={props.height}
      muted
      loop
      playsInline
      preload="none"
      controls={still}
      aria-label={props.label}
    />
  );
}
