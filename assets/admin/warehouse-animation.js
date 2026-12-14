import { el } from './ui.js';

let activeWarehousePreview = null;

function disposeActivePreview() {
  if (!activeWarehousePreview) return;
  activeWarehousePreview.observer.disconnect();
  activeWarehousePreview.preview.dispose();
  activeWarehousePreview = null;
}

const TITLES = {
  putaway: 'Carton moving to shelf',
  pick: 'Item picked from shelf',
  pack: 'Parcel packed at the station',
  label: 'Shipping label applied',
  ship: 'Parcel moving to dispatch',
};

export async function showWarehouseAnimation(root, direction, location, sku) {
  if (!root) return;
  disposeActivePreview();
  root.querySelector('.warehouse-animation')?.remove();

  const title = TITLES[direction] || 'Warehouse movement';
  const stage = el('section', { class: 'warehouse-animation', 'aria-label': title });
  const canvas = el('canvas', { class: 'warehouse-animation-canvas', 'aria-hidden': 'true' });
  const fallback = el('div', { class: 'warehouse-animation-fallback', 'data-direction': direction, 'aria-hidden': 'true' },
    el('span', { class: 'warehouse-animation-rack' }),
    el('span', { class: 'warehouse-animation-table' }),
    el('span', { class: 'warehouse-animation-box' }),
    el('span', { class: 'warehouse-animation-label' }),
    el('span', { class: 'warehouse-animation-arrow' }));
  const caption = el('div', { class: 'warehouse-animation-caption', role: 'status' },
    el('strong', { text: title }),
    el('span', { text: `${sku} · ${location}` }),
    el('small', { text: 'Illustrative warehouse view, not an exact shelf map.' }));
  stage.append(canvas, fallback, caption);
  root.append(stage);

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  fallback.style.setProperty('--move-duration', reducedMotion ? '1ms' : '1200ms');
  const runFallback = () => {
    canvas.hidden = true;
    fallback.hidden = false;
  };
  const finishFallbackAnimation = async () => {
    const animations = fallback.getAnimations?.({ subtree: true }) || [];
    await Promise.all(animations.map((animation) => animation.finished.catch((error) => {
      if (error.name !== 'AbortError') throw error;
    })));
  };
  fallback.hidden = true;

  if (!(window.WebGLRenderingContext || window.WebGL2RenderingContext)) {
    runFallback();
    await finishFallbackAnimation();
    return;
  }

  let preview;
  try {
    const { createWarehousePreview, illustrativeShelfSlotForCode } = await import('/assets/calculator/warehouse.js?v=4');
    if (!stage.isConnected) return;
    preview = createWarehousePreview(canvas, document.createElement('canvas'));
    const observer = new MutationObserver(() => {
      if (!stage.isConnected && activeWarehousePreview?.preview === preview) disposeActivePreview();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    activeWarehousePreview = { preview, observer };
    preview.update([]);
    fallback.hidden = true;
    await preview.animateMovement({
      direction,
      shelfSlot: illustrativeShelfSlotForCode(location),
      duration: reducedMotion ? 250 : 1400,
    });
  } catch (error) {
    console.warn('3D warehouse animation unavailable:', error);
    if (activeWarehousePreview?.preview === preview) disposeActivePreview();
    else preview?.dispose();
    if (stage.isConnected) {
      runFallback();
      await finishFallbackAnimation();
    }
  }
}
