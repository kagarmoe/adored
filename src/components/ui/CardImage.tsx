"use client";

import { useState } from "react";
import Image from "next/image";

interface CardImageProps {
  /** Authenticated /file URL. Absent => fallback shows. */
  src?: string;
  alt: string;
  /** Shown when there is no photo OR the photo keeps failing to load. */
  fallback: React.ReactNode;
}

/** One fresh request after a failure before the fallback: a phone on cellular, or a cold
 *  first resize of a large photo, drops a request now and then — that is not a lost photo. */
const MAX_ATTEMPTS = 2;

export function CardImage({ src, alt, fallback }: CardImageProps) {
  const [failure, setFailure] = useState<{ src: string; count: number } | null>(null);
  const failures = failure && failure.src === src ? failure.count : 0;
  if (!src || failures >= MAX_ATTEMPTS) return <>{fallback}</>;
  return (
    <Image
      key={`${src}#${failures}`}
      src={src}
      alt={alt}
      fill
      className="object-cover"
      unoptimized
      onError={() =>
        setFailure((prev) => ({ src, count: prev && prev.src === src ? prev.count + 1 : 1 }))
      }
    />
  );
}
