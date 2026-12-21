import LZString from 'lz-string';
import { expect, it } from 'vitest';
import metrics from '../config/excalifont-metrics.json' with { type: 'json' };
import config from '../config/mcp-runtime.json' with { type: 'json' };
import layout from '../config/practice-canvas.json' with { type: 'json' };
import type { Block } from '../src/block-map.js';
import { readDesignCanvas, writeDesignCanvas } from '../src/design-canvas.js';
import { designSessionTemplate } from '../src/design-session.js';
import { blockReviewCanvas } from '../src/sd-blocks.js';

const drawing = {
  type: 'excalidraw', version: 2, source: 'test',
  elements: [
    { id: 'node', type: 'rectangle', x: 100, y: 50, width: 200, height: 100, boundElements: [{ id: 'edge', type: 'arrow' }] },
    { id: 'edge', type: 'arrow', x: 300, y: 100, width: 150, height: 0, points: [[0, 0], [150, 0]], startBinding: { elementId: 'node', focus: 0, gap: 1 } },
  ], appState: { viewBackgroundColor: '#ffffff', zoom: { value: 1 } },
  files: { asset: { id: 'asset', mimeType: 'image/png', dataURL: 'data:image/png;base64,dGVzdA==', created: 1 } },
};
const markdown = (json: string, compressed = false) => `---\ntags: [excalidraw]\n---\n\n## Text Elements\nOld summary ^old\n\n%%\n## Drawing\n\`\`\`${compressed ? 'compressed-json' : 'json'}\n${compressed ? LZString.compressToBase64(json) : json}\n\`\`\`\n%%\n`;

it.each([false, true])('preserves the whole native scene from drawing data (compressed: %s)', compressed => {
  expect(readDesignCanvas(markdown(JSON.stringify(drawing), compressed), config.limits)).toEqual({
    encoding: compressed ? 'compressed-json' : 'json', drawing,
  });
});

it.each(['', '## Drawing\n```json\nnot JSON\n```', '## Drawing\n```compressed-json\nAAAA\n```',
  markdown(JSON.stringify(drawing)) + markdown(JSON.stringify(drawing)),
  markdown(JSON.stringify({ ...drawing, type: 'not-excalidraw' })),
  markdown(JSON.stringify({ ...drawing, elements: [drawing.elements[0], drawing.elements[0]] })),
  markdown(JSON.stringify({ ...drawing, elements: [{ id: 'missing-geometry', type: 'text' }] })),
])('rejects malformed or ambiguous canvases without returning a replacement scene', value => {
  expect(() => readDesignCanvas(value, config.limits)).toThrow('invalid_design_canvas');
});

it('bounds compressed input and expanded scene output before parsing it', () => {
  expect(() => readDesignCanvas('## Drawing\n```compressed-json\n' + 'A'.repeat(20) + '\n```', { ...config.limits, canvasCompressedCharacters: 16 })).toThrow('design_canvas_too_large');
  expect(() => readDesignCanvas(markdown('x'.repeat(200), true), { ...config.limits, canvasSceneBytes: 100 })).toThrow('design_canvas_too_large');
});

const font = metrics as { advanceEm: Record<string, number>; fallbackEm: number; kerningAllowance: number };
const renderedWidth = (line: string, fontSize: number) => Array.from(line).reduce((sum, glyph) => sum + (font.advanceEm[glyph] ?? font.fallbackEm) * fontSize, 0) * (1 + font.kerningAllowance);
const blockScenario = 'A stock trading app sends each user updates about their own orders, such as "filled" or "cancelled".\n\nGiven:\n' +
  '- 500,000 users are online, spread across 50 connection servers.\n' +
  "- Each user's app keeps one WebSocket open to one of these servers. The protocol is already decided.\n" +
  '- A separate Order Service produces the updates. Each update is small and goes to exactly one user.\n\nDraw:\n' +
  "1. How an update travels from the Order Service to the right user's phone.\n" +
  "2. What happens when a user's phone loses signal for one minute and then comes back, possibly on a different server. Two of their orders are filled during that minute. The user must not miss either update, and must keep receiving new ones.\n\n" +
  'Label your arrows with what is sent.';
const block: Block = { id: 'real-time-updates', title: 'Real-time Updates', note: 'Core Concepts/Real-time Updates', points: [], cards: [] };

it.each([
  // Rendered by Excalidraw 0.18.1 at 20px, kerning included, measured with canvas measureText.
  ['A stock trading app sends each user updates about their own orders, such as "filled"', 833.06],
  ['Design: Design a URL shortener', 310.72],
  ['3. API / Interface', 185.38],
])('budgets Excalifont glyphs no narrower than Excalidraw renders %j', (line, rendered) => {
  expect(renderedWidth(line, 20)).toBeGreaterThanOrEqual(rendered);
  expect(renderedWidth(line, 20)).toBeLessThan(rendered * 1.02);
});

it.each([
  ['an SD Blocks review', blockReviewCanvas(block, { block: block.id, attempt_id: 'width', scenario: blockScenario }, '2026-12-17').canvas.drawing],
  ['a System Design session', designSessionTemplate({ topic: 'Design a URL shortener', short_topic: 'URL-Shortener' }, '2026-12-17').canvas.drawing],
  ['a long System Design topic', designSessionTemplate({ topic: 'Design '.repeat(28) + 'x'.repeat(4), short_topic: 'Long' }, '2026-12-17').canvas.drawing],
])('sizes every text element of %s to its widest rendered line', (_name, drawing) => {
  for (const field of drawing.elements) {
    const rows = field.text.split('\n');
    const widest = Math.max(...rows.map(row => renderedWidth(row, field.fontSize)));
    expect(field.width).toBe(Math.ceil(widest));
    expect(field.width).toBeLessThanOrEqual(layout.maximumTextWidth);
    expect(field.height).toBe(rows.length * field.fontSize * field.lineHeight);
    expect(field.autoResize).toBe(field.text === field.originalText);
  }
});

it('opens every new practice canvas on Excalidraw light gray, in the widget scene and in the note draft', () => {
  // The second Canvas background swatch in Excalidraw 0.18.1, which the widget loads.
  const lightGray = '#f8f9fa';
  const review = blockReviewCanvas(block, { block: block.id, attempt_id: 'background', scenario: blockScenario }, '2026-12-21').canvas;
  const session = designSessionTemplate({ topic: 'Design a URL shortener', short_topic: 'URL-Shortener' }, '2026-12-21');
  const note = session.files.find(file => file.path === session.canvas.path)!.content;
  for (const scene of [review.drawing, session.canvas.drawing, readDesignCanvas(note, config.limits).drawing]) {
    expect(scene.appState).toMatchObject({ viewBackgroundColor: lightGray });
  }
});

it.each(['#ffffff', '#fffce8'])('keeps the background %s stored in a saved canvas when it is opened, edited and saved', stored => {
  const saved = markdown(JSON.stringify({ ...drawing, appState: { viewBackgroundColor: stored } }), true);
  const { drawing: opened } = readDesignCanvas(saved, config.limits);
  const edited = { ...opened, elements: opened.elements.map(element => ({ ...element, x: element.x + 10 })) };
  expect(readDesignCanvas(writeDesignCanvas(saved, edited), config.limits).drawing.appState).toEqual({ viewBackgroundColor: stored });
});

it('wraps a long block prompt near the maximum width at word boundaries without changing its source', () => {
  const field = blockReviewCanvas(block, { block: block.id, attempt_id: 'wrap', scenario: blockScenario }, '2026-12-17').canvas.drawing.elements[1]!;
  const rows = field.text.split('\n');
  expect(field.originalText).toBe(`Scenario\n${blockScenario}`);
  expect(rows.length).toBeGreaterThan(field.originalText.split('\n').length);
  expect(field.width).toBeGreaterThan(layout.maximumTextWidth * 0.9);
  expect(rows.every(row => row === row.trim())).toBe(true);
  expect(field.text.replaceAll('\n', ' ').replace(/ +/gu, ' ')).toBe(field.originalText.replaceAll('\n', ' ').replace(/ +/gu, ' '));
});

it('breaks an unbroken token that is wider than the maximum width', () => {
  const field = blockReviewCanvas(block, { block: block.id, attempt_id: 'token', scenario: 'x'.repeat(400) }, '2026-12-17').canvas.drawing.elements[1]!;
  const rows = field.text.split('\n');
  expect(rows.length).toBeGreaterThan(2);
  expect(rows.join('')).toBe(`Scenario${'x'.repeat(400)}`);
  expect(rows.every(row => renderedWidth(row, field.fontSize) <= layout.maximumTextWidth)).toBe(true);
});
