import { useEffect } from 'react';

const nonEditingInput = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/;
const scrollAreas = '.studio-workspace, .orchestrator-scroll-container, .producer-body, .project-studio-details, .studio-asset-preview-body, .studio-maximized-output-body';

// Browser chrome does not drive the shell. Only a focused editor may borrow
// the visual viewport height when the on-screen keyboard takes space.
export function useStudioKeyboardViewport(shell) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!shell || !viewport) return;
    const mobile = window.matchMedia('(max-width: 768px)');
    let frame;
    let keepFieldVisible = false;

    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const field = document.activeElement;
        const isEditor = field && (field.isContentEditable || field.tagName === 'TEXTAREA'
          || (field.tagName === 'INPUT' && !nonEditingInput.test(field.type)));
        if (!mobile.matches || viewport.scale !== 1 || !isEditor || !shell.contains(field)) {
          shell.style.removeProperty('--studio-editing-height');
          keepFieldVisible = false;
          return;
        }
        shell.style.setProperty('--studio-editing-height', Math.floor(viewport.height) + 'px');
        if (keepFieldVisible) {
          const area = field.closest(scrollAreas);
          if (area) {
            const bounds = area.getBoundingClientRect();
            const rect = field.getBoundingClientRect();
            const lowerEdge = Math.min(bounds.bottom, viewport.offsetTop + viewport.height) - 12;
            const upperEdge = Math.max(bounds.top, viewport.offsetTop) + 12;
            if (rect.bottom > lowerEdge) area.scrollTop += rect.bottom - lowerEdge;
            else if (rect.top < upperEdge) area.scrollTop -= upperEdge - rect.top;
          }
        }
        keepFieldVisible = false;
      });
    }

    function resize() {
      keepFieldVisible = true;
      update();
    }

    shell.addEventListener('focusin', update);
    shell.addEventListener('focusout', update);
    viewport.addEventListener('resize', resize);
    mobile.addEventListener('change', update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      shell.style.removeProperty('--studio-editing-height');
      shell.removeEventListener('focusin', update);
      shell.removeEventListener('focusout', update);
      viewport.removeEventListener('resize', resize);
      mobile.removeEventListener('change', update);
    };
  }, [shell]);
}
