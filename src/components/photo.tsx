"use client";

import { useState } from "react";

import { cn } from "cn";

/**
 * A photo from a chat. Opens in full in a new tab.
 *
 * A plain <img>: the image optimizer needs the dimensions up front, which
 * WhatsApp does not send, and would keep public copies of private photos. The
 * height is fixed by the caller, so a thread does not jump while one loads.
 */
export function Photo({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();

  // Also where a HEIC original ends up: few browsers can draw one.
  if (failedSrc === src) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="text-sm underline">
        Photo cannot be shown here. Open file
      </a>
    );
  }

  return (
    <a href={src} target="_blank" rel="noreferrer" className="contents">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        onError={() => setFailedSrc(src)}
        className={cn("bg-muted object-cover", className)}
      />
    </a>
  );
}
