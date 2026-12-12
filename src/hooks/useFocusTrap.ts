import { useEffect } from 'react';

const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function useFocusTrap(containerRef: { current: HTMLElement | null }, active: boolean, initialFocus?: { current: HTMLElement | null }) {
    useEffect(() => {
        const container = containerRef.current;
        if (!active || !container) return;

        const previouslyFocused = document.activeElement as HTMLElement | null;

        const getFocusable = () => Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
            .filter(el => !el.matches(':disabled'));

        (initialFocus?.current ?? getFocusable()[0])?.focus();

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
            previouslyFocused?.focus?.();
        };
    }, [active, containerRef, initialFocus]);
}
