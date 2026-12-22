import { runInNewContext } from 'node:vm';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expect, it } from 'vitest';
import type { Block } from '../src/block-map.js';
import { designSessionTemplate } from '../src/design-session.js';
import { registerCanvasWidget } from '../src/practice-canvas-widget.js';
import { blockReviewCanvas } from '../src/sd-blocks.js';

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type View = { scrollX: number; scrollY: number; zoom: { value: number } };
type Scene = { elements: { id: string; type: string; x: number; y: number; width: number; height: number }[]; appState: object };
const rect = (left: number, top: number, right: number, bottom: number): Rect => ({ left, top, right, bottom, width: right - left, height: bottom - top });

/**
 * Excalidraw 0.18.1 controls as measured in the widget, by panel size. On desktop, `stylePanel` is where the
 * style panel appears below the menu button once a tool or element is selected, and `mainMenu` is where the
 * main menu opens from that button; the phone layout, below 730 px, has neither.
 */
const desktopPopovers = { stylePanel: rect(16, 126, 216, 702), mainMenu: rect(16, 110, 256, 583) };
const layouts = {
  desktop: { board: rect(0, 50, 1280, 860), controls: { '.App-menu_top__left': rect(16, 66, 52, 102), '.App-toolbar-container': rect(364, 66, 916, 110),
    '.HintViewer': rect(364, 118, 916, 141), '.layer-ui__wrapper__footer-left': rect(16, 808, 228, 844) }, ...desktopPopovers },
  narrowDesktop: { board: rect(0, 50, 800, 950), controls: { '.App-menu_top__left': rect(16, 66, 52, 102), '.App-toolbar-container': rect(120, 66, 670, 110),
    '.HintViewer': rect(120, 118, 670, 141), '.layer-ui__wrapper__footer-left': rect(16, 898, 228, 934) }, ...desktopPopovers },
  chat: { board: rect(0, 50, 680, 410), controls: { '.App-toolbar-container': rect(118, 66, 563, 110), '.App-bottom-bar .App-toolbar': rect(14, 348, 666, 396),
    '.mobile-misc-tools-container': rect(643, 130, 680, 231) } },
  narrowTall: { board: rect(0, 50, 575, 950), controls: { '.App-toolbar-container': rect(65, 66, 510, 110), '.App-bottom-bar .App-toolbar': rect(14, 888, 561, 936),
    '.mobile-misc-tools-container': rect(538, 130, 575, 232) } },
  phone: { board: rect(0, 50, 390, 844), controls: { '.App-toolbar-container': rect(9, 66, 381, 106), '.App-bottom-bar .App-toolbar': rect(14, 782, 376, 830),
    '.mobile-misc-tools-container': rect(353, 130, 390, 231) } },
};
type Layout = { board: Rect; controls: Partial<Record<string, Rect>>; stylePanel?: Rect; mainMenu?: Rect };
type Probe = { className: string; style: Record<string, string>; parent?: string; getBoundingClientRect: () => Rect; remove: () => void };

function widgetScript() {
  let html = '';
  registerCanvasWidget({ registerResource: (_name: string, _uri: string, _config: object, read: () => { contents: { text: string }[] }) => {
    html = read().contents[0]!.text;
  } } as unknown as McpServer, false);
  // The vm has no module loader, so route the widget's CDN imports to the stubs below.
  return /<script type="module">([\s\S]*)<\/script>/u.exec(html)![1]!.replaceAll('import(', 'load(');
}

/** Runs the served widget script with a stub browser, host and editor. */
async function openWidget(drawing: Scene, initial: Layout) {
  let layout = initial;
  let view: View = { scrollX: 0, scrollY: 0, zoom: { value: 1 } };
  const listeners = new Map<string, () => void>();
  const listen = (type: string, listener: () => void) => { listeners.set(type, listener); };
  const node = () => ({ textContent: '', hidden: false, disabled: true, onclick: undefined as undefined | (() => Promise<void>), focus() {} });
  const nodes: Record<string, ReturnType<typeof node>> = {};
  const control = (name: string) => {
    const box = layout.controls[name];
    // Like Excalidraw's stylesheet, size and place a style panel added to the menu column as the real one.
    return box && { getBoundingClientRect: () => box, append: (probe: Probe) => { probe.parent = name; attached.add(probe); } };
  };
  const attached = new Set<Probe>();
  const board = { addEventListener: listen, getBoundingClientRect: () => layout.board, querySelector: control, querySelectorAll: (selector: string) =>
    selector.split(', ').flatMap(name => control(name) ?? []) };
  const createElement = () => {
    const probe: Probe = { className: '', style: {}, remove: () => { attached.delete(probe); },
      getBoundingClientRect: () => {
        const classes = probe.className.split(' ');
        const placed = attached.has(probe) && probe.parent === '.App-menu_top__left';
        return placed && classes.includes('App-menu__left') && layout.stylePanel || placed && classes.includes('dropdown-menu') && layout.mainMenu || rect(0, 0, 0, 0);
      } };
    return probe;
  };
  let change = () => {}, resized = () => {};
  const editor = { getSceneElements: () => drawing.elements, getAppState: () => ({ ...view }), getFiles: () => ({}),
    updateScene: ({ appState }: { appState: View }) => { view = appState; change(); }, refresh: () => { change(); } };
  const app = { ontoolresult: (async () => {}) as (result: object) => Promise<void>, connect: async () => {}, getHostContext: () => ({}), getHostCapabilities: () => ({}),
    sendMessage: async () => ({}) };
  const Excalidraw = {};
  const modules = { App: function App() { return app; }, createRoot: () => ({ render: () => { change(); } }), Excalidraw,
    serializeAsJSON: () => JSON.stringify(drawing),
    default: { createElement: (_type: object, props: { onChange: (elements: object[]) => void; excalidrawAPI: (api: object) => void }) => {
      props.excalidrawAPI(editor); change = () => { props.onChange(drawing.elements); };
    } } };
  const frame = (callback: () => void) => { callback(); };
  runInNewContext(widgetScript(), { load: async () => modules, window: { addEventListener: listen }, performance, requestAnimationFrame: frame,
    ResizeObserver: class { constructor(callback: () => void) { resized = callback; } observe() {} },
    document: { createElement, querySelector: (selector: string) => selector === '#board' ? board : nodes[selector] ??= node(),
      body: { toggleAttribute() {}, style: { setProperty() {}, removeProperty() {} } } } });
  await new Promise(resolve => setImmediate(resolve));
  await app.ontoolresult({ structuredContent: { canvas: { path: 'canvas', drawing } } });
  return { view: () => view, leftovers: () => attached.size, deliverAgain: () => app.ontoolresult({ structuredContent: { canvas: { path: 'canvas', drawing } } }),
    resize: (next: Layout) => { layout = next; resized(); },
    use: (type: string, next: View) => { listeners.get(type)!(); view = next; change(); },
    review: async () => { await nodes['#review']!.onclick!(); return nodes['[role=status]']!.textContent; } };
}

/** Where the title and the first section appear on screen. */
function onScreen(drawing: Scene, view: View, { board }: Layout) {
  return drawing.elements.slice(0, 2).map(e => {
    const left = board.left + (e.x + view.scrollX) * view.zoom.value, top = board.top + (e.y + view.scrollY) * view.zoom.value;
    return rect(left, top, left + e.width * view.zoom.value, top + e.height * view.zoom.value);
  });
}
const covers = (control: Rect, text: Rect) => text.left < control.right && text.right > control.left && text.top < control.bottom && text.bottom > control.top;
/** The title starts in view below the top controls, and the text is large enough to read. */
function expectReadable(drawing: Scene, view: View, layout: Layout) {
  const [title, section] = onScreen(drawing, view, layout);
  expect(view.zoom.value).toBeGreaterThanOrEqual(0.7);
  expect(view.zoom.value).toBeLessThanOrEqual(1);
  expect(title!.top).toBeGreaterThanOrEqual(layout.board.top);
  for (const name of ['.App-menu_top__left', '.App-toolbar-container', '.HintViewer']) {
    const control = layout.controls[name];
    if (control) expect(title!.top).toBeGreaterThanOrEqual(control.bottom);
  }
  for (const text of [title!, section!]) expect(text.left).toBeGreaterThanOrEqual(layout.stylePanel?.right ?? layout.board.left);
  expect(section!.top).toBeLessThan(layout.controls['.App-bottom-bar .App-toolbar']?.top ?? layout.board.bottom);
}
/** The whole title and first section are in view with no control over them, even once the style panel or main menu shows. */
function fitsClear(drawing: Scene, view: View, layout: Layout) {
  const controls = [...Object.values(layout.controls), layout.stylePanel, layout.mainMenu].filter(control => control !== undefined);
  return onScreen(drawing, view, layout).every(text => text.left >= layout.board.left && text.top >= layout.board.top &&
    text.right <= layout.board.right && text.bottom <= layout.board.bottom && !controls.some(control => covers(control, text)));
}

const scenario = 'A stock trading app sends each user updates about their own orders, such as "filled" or "cancelled".\n\nGiven:\n- 500,000 users are online.\n\nDraw:\n1. How an update travels.\n2. What happens after a disconnect.';
const review = (title: string): Scene => {
  const block: Block = { id: 'updates', title, note: 'note.md', cards: [], points: [] };
  return blockReviewCanvas(block, { block: block.id, attempt_id: 'view', scenario }, '2026-12-21').canvas.drawing;
};
const session = (topic: string): Scene => designSessionTemplate({ topic, short_topic: 'View' }, '2026-12-21').canvas.drawing;
const canvases: [string, Scene][] = [['SD Blocks', review('Real-time Updates')], ['long SD Blocks', review('Real-time Updates '.repeat(7))],
  ['System Design', session('Design a URL shortener')], ['long System Design', session('Design '.repeat(28))]];

it.each(canvases.flatMap(([name, drawing]) => Object.entries(layouts).map(([size, layout]) => [name, size, drawing, layout] as const)))(
  'opens a %s canvas at %s size with a readable title clear of the controls', async (_name, _size, drawing, layout) => {
    const before = structuredClone(drawing);
    expect(() => expectReadable(drawing, { scrollX: 0, scrollY: 0, zoom: { value: 1 } }, layout)).toThrow();
    const view = (await openWidget(drawing, layout)).view();
    expectReadable(drawing, view, layout);
    // Below full size, the view either fits everything or has stopped at the readable minimum.
    expect(view.zoom.value === 0.7 || fitsClear(drawing, view, layout)).toBe(true);
    expect(drawing).toEqual(before);
  });

it.each(canvases)('shows the whole title and first section of a %s canvas in a large panel', async (_name, drawing) => {
  const view = (await openWidget(drawing, layouts.desktop)).view();
  expect(fitsClear(drawing, view, layouts.desktop)).toBe(true);
  expect(view.zoom.value).toBeGreaterThan(0.9);
});

it.each(canvases.flatMap(([name, drawing]) => Object.entries(layouts).map(([size, layout]) => [name, size, drawing, layout as Layout] as const)))(
  'starts a %s canvas at %s size where the style panel shown for a selected tool cannot cover it', async (_name, _size, drawing, layout) => {
    const widget = await openWidget(drawing, layout);
    const view = widget.view();
    const texts = onScreen(drawing, view, layout);
    const left = Math.round(texts[0]!.left);
    for (const text of texts) expect(Math.round(text.left)).toBe(left);
    // The same 16px gap as from the other canvas edges: right of the panel on desktop, right of the canvas edge on a phone.
    expect(left).toBeGreaterThanOrEqual((layout.stylePanel?.right ?? layout.board.left) + 16);
    if (layout.stylePanel) for (const text of texts) expect(covers(layout.stylePanel, text)).toBe(false);
    if (!layout.mainMenu) expect(left).toBe(layout.board.left + 16);
    // The text also starts clear of the main menu unless whole lines then no longer fit at the minimum zoom.
    else if (left < layout.mainMenu.right + 16) {
      expect(view.zoom.value).toBe(0.7);
      expect(Math.max(...texts.map(text => text.right))).toBeGreaterThan(layout.board.right - 16 - 0.01);
    } else expect(left).toBe(layout.mainMenu.right + 16);
    expect(widget.leftovers()).toBe(0);
  });

it.each(canvases)('starts a %s canvas clear of the main menu in a large panel', async (_name, drawing) => {
  for (const text of onScreen(drawing, (await openWidget(drawing, layouts.desktop)).view(), layouts.desktop)) {
    expect(text.left).toBeCloseTo(layouts.desktop.mainMenu.right + 16);
  }
});

it('gives up clearing the main menu only as far as whole lines need', async () => {
  const drawing = review('Real-time Updates');
  const [, section] = drawing.elements;
  // Wide enough at 70% for whole lines 10px left of where the text would clear the main menu.
  const board = rect(0, 50, layouts.narrowDesktop.mainMenu.right + 16 - 10 + section!.width * 0.7 + 16, 950);
  const layout = { ...layouts.narrowDesktop, board };
  const view = (await openWidget(drawing, layout)).view();
  const texts = onScreen(drawing, view, layout);
  expect(view.zoom.value).toBe(0.7);
  expect(texts[0]!.left).toBeCloseTo(layouts.narrowDesktop.mainMenu.right + 6);
  expect(texts[1]!.right).toBeCloseTo(board.right - 16);
});

it('keeps text clear of the style panel in a narrow desktop panel, letting long lines continue to the right', async () => {
  const drawing = review('Real-time Updates');
  const view = (await openWidget(drawing, layouts.narrowDesktop)).view();
  const [title, section] = onScreen(drawing, view, layouts.narrowDesktop);
  expect(view.zoom.value).toBe(0.7);
  expect(title!.left).toBeCloseTo(layouts.narrowDesktop.stylePanel.right + 16);
  expect(section!.right).toBeGreaterThan(layouts.narrowDesktop.board.right);
});

it('starts clear of the style panel and main menu after a phone-sized panel is expanded', async () => {
  const drawing = review('Real-time Updates');
  const widget = await openWidget(drawing, layouts.chat);
  expect(onScreen(drawing, widget.view(), layouts.chat)[0]!.left).toBeCloseTo(16);
  widget.resize(layouts.desktop);
  expect(onScreen(drawing, widget.view(), layouts.desktop)[0]!.left).toBeCloseTo(layouts.desktop.mainMenu.right + 16);
});

it('fits an untouched canvas again when the panel is expanded', async () => {
  const drawing = session('Design '.repeat(28));
  const widget = await openWidget(drawing, layouts.chat);
  expect(widget.view().zoom.value).toBe(0.7);
  widget.resize(layouts.desktop);
  expect(fitsClear(drawing, widget.view(), layouts.desktop)).toBe(true);
  expect(widget.view().zoom.value).toBeGreaterThan(0.9);
});

it.each(['pointerdown', 'wheel', 'keydown'])('never moves the view again after the learner uses the canvas (%s)', async type => {
  const widget = await openWidget(review('Real-time Updates'), layouts.chat);
  const own = { scrollX: -340, scrollY: -120, zoom: { value: 1.5 } };
  widget.use(type, own);
  expect(await widget.review()).toBe('Sent for review');
  await widget.deliverAgain();
  widget.resize(layouts.desktop);
  expect(widget.view()).toEqual(own);
});

it('leaves a drawing without text at the default view', async () => {
  const widget = await openWidget({ elements: [{ id: 'box', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }], appState: {} }, layouts.desktop);
  expect(widget.view()).toEqual({ scrollX: 0, scrollY: 0, zoom: { value: 1 } });
});
