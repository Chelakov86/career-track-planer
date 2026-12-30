import { useEffect } from 'react';

const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

type FocusRef = { current: HTMLElement | null };

export function canFocus(element?: HTMLElement | null): element is HTMLElement {
    return !!element && element !== document.body && !element.matches(':disabled') &&
        !element.closest('[inert]') && element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible';
}

export function useFocusTrap(containerRef: FocusRef, active: boolean, initialFocus?: FocusRef, returnFallback?: FocusRef) {
    useEffect(() => {
        const container = containerRef.current;
        if (!active || !container) return;

        const previouslyFocused = document.activeElement as HTMLElement | null;

        const getFocusable = () => Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
            .filter(el => el.tabIndex >= 0 && canFocus(el));

        (canFocus(initialFocus?.current) ? initialFocus.current : getFocusable()[0])?.focus();

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Tab') return;
            const items = getFocusable();
            if (items.length === 0) return;
            const f = items[0];
            const l = items[items.length - 1];
            if (e.shiftKey && document.activeElement === f) {
                e.preventDefault();
                l.focus();
            } else if (!e.shiftKey && document.activeElement === l) {
                e.preventDefault();
                f.focus();
            }
        };

        container.addEventListener('keydown', onKeyDown);
        return () => {
            container.removeEventListener('keydown', onKeyDown);
            if (document.activeElement === document.body || container.contains(document.activeElement)) {
                (canFocus(previouslyFocused) ? previouslyFocused : returnFallback?.current)?.focus();
            }
        };
    }, [active, containerRef, initialFocus, returnFallback]);
}
