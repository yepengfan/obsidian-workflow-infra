/**
 * Browser code for the canvas widget: `createOpeningView(board)` returns a
 * function that starts the title clear of Excalidraw's own controls, including
 * the style panel that appears once a tool is selected, and shows as much of the
 * first section as fits at a readable size. Call it after every editor update.
 * It follows size and layout changes until the learner first uses the canvas,
 * then never moves the view.
 *
 * Only the view changes, never the drawing, so saved canvases benefit as well.
 */
export const openingViewScript = `
function createOpeningView(board) {
  // At 70% the 20px template text stays about 14px high; longer content runs on below or to the right.
  const gap = 16, minimumZoom = 0.7;
  let used = false, applied;
  const use = () => { used = true; };
  board.addEventListener('pointerdown', use, {capture:true, once:true});
  board.addEventListener('wheel', use, {capture:true, once:true, passive:true});
  // Excalidraw also handles shortcuts when nothing on the board has focus.
  window.addEventListener('keydown', use, {capture:true, once:true});
  const edges = (selector, side) => [...board.querySelectorAll(selector)].map(node => node.getBoundingClientRect())
    .filter(rect => rect.width && rect.height).map(rect => rect[side]);
  // On desktop, Excalidraw shows its style panel below the menu button once a tool or element is selected,
  // so it is not on screen yet. Measure a hidden copy, which Excalidraw's stylesheet sizes and places like
  // the real panel. The phone layout has no menu column and keeps styles in its bottom bar.
  const stylePanelRight = () => {
    const column = board.querySelector('.App-menu_top__left');
    if (!column?.getBoundingClientRect().width) return [];
    const panel = document.createElement('div');
    panel.className = 'Island App-menu__left';
    panel.style.visibility = 'hidden';
    column.append(panel);
    const {right, width} = panel.getBoundingClientRect();
    panel.remove();
    return width ? [right] : [];
  };
  return editor => {
    if (used) return;
    // Templates create the title and then the first section before anything the learner adds.
    const texts = editor.getSceneElements().filter(e => e.type === 'text' && !e.containerId).slice(0, 2);
    if (!texts.length) return;
    const [title] = texts;
    const canvas = board.getBoundingClientRect();
    const top = Math.max(canvas.top, ...edges('.App-menu_top__left, .App-toolbar-container, .HintViewer', 'bottom')) + gap;
    const bottom = Math.min(canvas.bottom, ...edges('.layer-ui__wrapper__footer-left, .App-bottom-bar .App-toolbar', 'top')) - gap;
    const right = Math.min(canvas.right, ...edges('.mobile-misc-tools-container', 'left')) - gap;
    const left = Math.max(canvas.left, ...stylePanelRight()) + gap;
    const width = Math.max(...texts.map(e => e.x + e.width)) - title.x;
    const height = Math.max(...texts.map(e => e.y + e.height)) - title.y;
    const fit = Math.min(1, (right - left) / width, (bottom - top) / height);
    const zoom = Math.max(minimumZoom, Math.floor(fit * 100) / 100);
    const view = {scrollX:(left - canvas.left) / zoom - title.x, scrollY:(top - canvas.top) / zoom - title.y, zoom:{value:zoom}};
    // Applying a view updates the editor, which calls this again.
    if (JSON.stringify(view) === applied) return;
    applied = JSON.stringify(view);
    editor.updateScene({appState:view});
  };
}`;
