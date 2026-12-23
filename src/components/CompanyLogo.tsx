import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Building2 } from 'lucide-react';
import {
  CompanyMonogramMotif,
  CompanyMonogramVisual,
  getCompanyMonogramVisual,
} from '../lib/companyMonogram';

export type CompanyLogoSize = 'sm' | 'md' | 'lg';

export interface CompanyLogoProps {
  name: string;
  logoUrl?: string | null;
  size?: CompanyLogoSize;
  className?: string;
}

const MAX_FAILED_URLS = 500;
const failedLogoUrls = new Set<string>();

function rememberFailedUrl(url: string) {
  if (failedLogoUrls.size >= MAX_FAILED_URLS) {
    const oldest = failedLogoUrls.values().next().value;
    if (oldest !== undefined) failedLogoUrls.delete(oldest);
  }
  failedLogoUrls.add(url);
}

const SIZE_CONFIG: Record<
  CompanyLogoSize,
  {
    box: string;
    imagePadding: string;
    text: string;
    icon: string;
  }
> = {
  sm: {
    box: 'w-6 h-6 rounded-md',
    imagePadding: 'p-0.5',
    text: 'text-[10px]',
    icon: 'w-3.5 h-3.5',
  },
  md: {
    box: 'w-9 h-9 rounded-lg',
    imagePadding: 'p-1',
    text: 'text-xs',
    icon: 'w-4 h-4',
  },
  lg: {
    box: 'w-12 h-12 rounded-lg',
    imagePadding: 'p-1.5',
    text: 'text-base',
    icon: 'w-5 h-5',
  },
};

const MotifOverlay: React.FC<{ motif: CompanyMonogramMotif; color: string }> = ({
  motif,
  color,
}) => {
  switch (motif) {
    case 'corner-arc':
      return (
        <svg
          viewBox="0 0 36 36"
          aria-hidden="true"
          focusable="false"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <circle cx="34" cy="34" r="18" fill={color} />
          <circle cx="3" cy="4" r="7" fill={color} opacity="0.55" />
        </svg>
      );
    case 'diagonal-band':
      return (
        <svg
          viewBox="0 0 36 36"
          aria-hidden="true"
          focusable="false"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <polygon points="14,36 36,14 36,26 26,36" fill={color} />
          <polygon points="0,10 10,0 16,0 0,16" fill={color} opacity="0.6" />
        </svg>
      );
    case 'nested-frame':
      return (
        <svg
          viewBox="0 0 36 36"
          aria-hidden="true"
          focusable="false"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <rect
            x="4"
            y="4"
            width="28"
            height="28"
            rx="5"
            fill="none"
            stroke={color}
            strokeWidth="2"
          />
        </svg>
      );
    case 'split-wedge':
      return (
        <svg
          viewBox="0 0 36 36"
          aria-hidden="true"
          focusable="false"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <polygon points="0,24 36,12 36,36 0,36" fill={color} opacity="0.7" />
        </svg>
      );
    case 'dot-grid':
      return (
        <svg
          viewBox="0 0 36 36"
          aria-hidden="true"
          focusable="false"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <circle cx="25" cy="7" r="2" fill={color} />
          <circle cx="31" cy="7" r="2" fill={color} />
          <circle cx="31" cy="13" r="2" fill={color} />
          <circle cx="5" cy="29" r="2" fill={color} />
          <circle cx="11" cy="29" r="2" fill={color} />
          <circle cx="5" cy="23" r="2" fill={color} />
        </svg>
      );
    case 'diamond-cut':
      return (
        <svg
          viewBox="0 0 36 36"
          aria-hidden="true"
          focusable="false"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          <polygon points="18,-4 40,18 18,40 -4,18" fill="none" stroke={color} strokeWidth="3.5" opacity="0.7" />
        </svg>
      );
  }
};

export const CompanyLogo: React.FC<CompanyLogoProps> = React.memo(({ name, ...props }) => {
  const visual = useMemo(() => getCompanyMonogramVisual(name), [name]);

  return React.createElement(CompanyLogoTile, {
    ...props,
    key: visual.normalizedName,
    visual,
  });
});

type CompanyLogoTileProps = Omit<CompanyLogoProps, 'name'> & { visual: CompanyMonogramVisual };

function CompanyLogoTile({
  visual,
  logoUrl,
  size = 'md',
  className = '',
}: CompanyLogoTileProps) {
  const normalizedUrl = logoUrl?.trim() || null;
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const latestUrlRef = useRef<string | null>(normalizedUrl);
  const pendingImgRef = useRef<HTMLImageElement | null>(null);
  latestUrlRef.current = normalizedUrl;

  useEffect(() => {
    if (!normalizedUrl) {
      setLoadedUrl(null);
      setFailedUrl(null);
      return;
    }

    if (failedLogoUrls.has(normalizedUrl)) {
      setFailedUrl(normalizedUrl);
      return;
    }

    setFailedUrl((prev) => (prev === normalizedUrl ? prev : null));
  }, [normalizedUrl]);

  const markDecoded = (img: HTMLImageElement, src: string) => {
    const finish = () => {
      if (latestUrlRef.current !== src || pendingImgRef.current !== img) return;
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        setLoadedUrl(src);
      } else {
        rememberFailedUrl(src);
        setFailedUrl(src);
      }
    };

    if (typeof img.decode === 'function') {
      img.decode().then(finish).catch(() => {
        if (latestUrlRef.current !== src || pendingImgRef.current !== img) return;
        rememberFailedUrl(src);
        setFailedUrl(src);
      });
    } else {
      finish();
    }
  };

  useEffect(() => {
    const img = pendingImgRef.current;
    if (!img || !normalizedUrl || normalizedUrl === loadedUrl || failedLogoUrls.has(normalizedUrl)) {
      return;
    }
    if (img.complete) {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        markDecoded(img, normalizedUrl);
      } else {
        rememberFailedUrl(normalizedUrl);
        setFailedUrl(normalizedUrl);
      }
    }
  }, [normalizedUrl, loadedUrl]);

  const isFailed = Boolean(normalizedUrl && (failedUrl === normalizedUrl || failedLogoUrls.has(normalizedUrl)));
  const isCandidateLoaded = Boolean(normalizedUrl && loadedUrl === normalizedUrl);
  const previousLoadedUrl = normalizedUrl && loadedUrl !== normalizedUrl ? loadedUrl : null;
  const hasVisibleImage = isCandidateLoaded || Boolean(previousLoadedUrl);
  const activeState = hasVisibleImage
    ? 'image'
    : visual.monogram
      ? 'monogram'
      : 'fallback-icon';
  const sizing = SIZE_CONFIG[size];

  return (
    <span
      data-testid="company-logo"
      data-company-logo-state={activeState}
      data-company-monogram={visual.monogram ?? ''}
      data-company-palette={visual.palette.id}
      data-company-motif={visual.motif}
      aria-hidden="true"
      className={`relative shrink-0 overflow-hidden border select-none flex items-center justify-center ${sizing.box} ${
        hasVisibleImage
          ? 'bg-white border-gray-200 dark:border-slate-600'
          : ''
      } ${className}`}
      style={
        hasVisibleImage
          ? undefined
          : {
              backgroundColor: visual.palette.background,
              borderColor: visual.palette.border,
              color: visual.palette.text,
            }
      }
    >
      {!hasVisibleImage && (
        <>
          {visual.monogram && (
            <MotifOverlay motif={visual.motif} color={visual.palette.motif} />
          )}
          <span className={`relative z-10 flex items-center justify-center font-bold leading-none tracking-tight ${sizing.text}`}>
            {visual.monogram ? (
              visual.monogram
            ) : (
              <Building2 className={sizing.icon} strokeWidth={2} aria-hidden="true" />
            )}
          </span>
        </>
      )}

      {previousLoadedUrl && (
        <span
          key={previousLoadedUrl}
          className={`w-full h-full flex items-center justify-center bg-white ${sizing.imagePadding}`}
        >
          <img
            src={previousLoadedUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            decoding="async"
            className="w-full h-full object-contain pointer-events-none select-none"
            onError={() => {
              rememberFailedUrl(previousLoadedUrl);
              setLoadedUrl((curr) => (curr === previousLoadedUrl ? null : curr));
            }}
          />
        </span>
      )}

      {normalizedUrl && (isCandidateLoaded || !isFailed) && (
        <span
          key={normalizedUrl}
          className={
            isCandidateLoaded
              ? `w-full h-full flex items-center justify-center bg-white ${sizing.imagePadding}`
              : `absolute inset-0 flex items-center justify-center opacity-0 pointer-events-none ${sizing.imagePadding}`
          }
        >
          <img
            ref={pendingImgRef}
            src={normalizedUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            decoding="async"
            className="w-full h-full object-contain pointer-events-none select-none"
            onLoad={(e) => {
              if (!isCandidateLoaded) {
                markDecoded(e.currentTarget, normalizedUrl);
              }
            }}
            onError={() => {
              rememberFailedUrl(normalizedUrl);
              setLoadedUrl((curr) => (curr === normalizedUrl ? null : curr));
              if (latestUrlRef.current === normalizedUrl) {
                setFailedUrl(normalizedUrl);
              }
            }}
          />
        </span>
      )}
    </span>
  );
}
