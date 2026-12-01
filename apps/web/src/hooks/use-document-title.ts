import { useEffect } from 'react';
import { BRAND_NAME } from '@/components/brand/brand';

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · ${BRAND_NAME}` : BRAND_NAME;
  }, [title]);
}
