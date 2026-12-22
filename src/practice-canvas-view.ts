/**
 * Excalidraw sizes its desktop main menu to its items (about 14.6rem in English). A minimum width lets
 * the opening view measure the menu before it opens; the items still fit without truncation.
 */
export const openingViewStyle = '.excalidraw .App-menu_top__left .dropdown-menu{min-width:15rem}';

/**
 * Browser code for the canvas widget: `createOpeningView(board)` returns a
 * function that starts the title clear of Excalidraw's own controls, including
 * the style panel and main menu that open below the menu button, and shows as
 * much of the first section as fits at a readable size. Call it after every
 * editor update. It follows size and layout changes until the learner first uses
 * the canvas, then never moves the view.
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
  // On desktop, the style panel opens below the menu button once a tool or element is selected, and the main
  // menu opens there from that button, so neither is on screen yet. Measure hidden copies, which
  // Excalidraw's stylesheet and openingViewStyle size and place like the real ones. The phone layout has no
  // menu column and opens both from its bottom bar.
  const popoverRight = className => {
    const column = board.querySelector('.App-menu_top__left');
    if (!column?.getBoundingClientRect().width) return -Infinity;
    const copy = document.createElement('div');
    copy.className = className;
    copy.style.visibility = 'hidden';
    column.append(copy);
    const {right, width} = copy.getBoundingClientRect();
    copy.remove();
    return width ? right : -Infinity;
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
    // The style panel stays open while the learner draws, so the text always starts clear of it. The main
    // menu closes again after one action, so the text clears it only while whole lines still fit at 70%.
    const pastPanel = Math.max(canvas.left, popoverRight('Island App-menu__left')) + gap;
    const pastMenu = Math.max(pastPanel, popoverRight('dropdown-menu') + gap);
    const width = Math.max(...texts.map(e => e.x + e.width)) - title.x;
    const height = Math.max(...texts.map(e => e.y + e.height)) - title.y;
    const fit = Math.min(1, (right - pastMenu) / width, (bottom - top) / height);
    const zoom = Math.max(minimumZoom, Math.floor(fit * 100) / 100);
    // Lines wider than that continue to the right rather than shrink below 70% or run under the panel.
    const left = Math.max(pastPanel, Math.min(pastMenu, right - width * zoom));
    const view = {scrollX:(left - canvas.left) / zoom - title.x, scrollY:(top - canvas.top) / zoom - title.y, zoom:{value:zoom}};
    // Applying a view updates the editor, which calls this again.
    if (JSON.stringify(view) === applied) return;
    applied = JSON.stringify(view);
    editor.updateScene({appState:view});
  };
}`;
