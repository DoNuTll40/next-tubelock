'use client';

import { useCallback, useState } from 'react';
import BrowserMediaImage from '@/components/BrowserMediaImage';

export default function VideoThumbnailImage({ src, alt = '', className = '', onLoad, ref, ...imageProps }) {
  const [portraitImage, setPortraitImage] = useState(null);
  const backdropSrc = portraitImage && portraitImage.source === src ? portraitImage.backdrop : null;

  const updateFit = useCallback((image) => {
    if (!image?.naturalWidth) return;
    // A poster may already contain its own landscape background.
    const backdrop = image.naturalHeight > image.naturalWidth ? image.currentSrc || image.src : null;
    setPortraitImage((previous) => {
      if (!backdrop) return null;
      if (previous?.source === src && previous.backdrop === backdrop) return previous;
      return { source: src, backdrop };
    });
  }, [src]);

  const attachImage = useCallback((image) => {
    const cleanup = typeof ref === 'function' ? ref(image) : undefined;
    if (ref && typeof ref !== 'function') ref.current = image;
    if (image?.complete) updateFit(image);
    return cleanup;
  }, [ref, updateFit]);

  return (
    <>
      {backdropSrc && (
        <BrowserMediaImage
          src={backdropSrc}
          crossOrigin={imageProps.crossOrigin}
          referrerPolicy={imageProps.referrerPolicy}
          loading={imageProps.loading}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 select-none object-cover opacity-30 blur-sm"
        />
      )}
      <BrowserMediaImage
        {...imageProps}
        ref={attachImage}
        src={src}
        alt={alt}
        onLoad={(event) => {
          updateFit(event.currentTarget);
          onLoad?.(event);
        }}
        className={`absolute inset-0 h-full w-full ${backdropSrc ? 'object-contain' : 'object-cover'} ${className}`}
      />
    </>
  );
}
