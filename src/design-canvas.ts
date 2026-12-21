import metrics from '../config/excalifont-metrics.json' with { type: 'json' };
import layout from '../config/practice-canvas.json' with { type: 'json' };
import LZString from 'lz-string';
import { z } from 'zod';
import { OperationError } from './errors.js';
import type { Settings } from './config.js';

type CanvasLimits = Pick<Settings['limits'], 'canvasCompressedCharacters' | 'canvasSceneBytes' | 'canvasElements'>;
const sceneSchema = z.looseObject({
  type: z.literal('excalidraw'), version: z.literal(2),
  elements: z.array(z.looseObject({
    id: z.string().min(1).max(100), type: z.string().min(1).max(64),
    x: z.number(), y: z.number(), width: z.number(), height: z.number(),
  })),
  appState: z.record(z.string(), z.unknown()).optional(),
  files: z.record(z.string(), z.unknown()).optional(),
});

/** Decode drawing data only. Never execute canvas text, links or embedded code. */
function drawingBlock(markdown: string) {
  const blocks = [...markdown.matchAll(/^## Drawing[ \t]*\r?\n\s*```(json|compressed-json)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gmu)];
  if (blocks.length !== 1) throw new OperationError('invalid_design_canvas');
  return blocks[0]!;
}

export function readDesignCanvas(markdown: string, limits: CanvasLimits) {
  const [, encoding, content] = drawingBlock(markdown);
  let json = content!;
  if (encoding === 'compressed-json') {
    const compressed = json.replace(/\s/gu, '');
    if (compressed.length > limits.canvasCompressedCharacters) throw new OperationError('design_canvas_too_large');
    if (!compressed.length || compressed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,3}$/u.test(compressed)) throw new OperationError('invalid_design_canvas');
    try { json = LZString.decompressFromBase64(compressed) ?? ''; }
    catch { throw new OperationError('invalid_design_canvas'); }
  }
  return { encoding: encoding as 'json' | 'compressed-json', drawing: parseScene(json, limits) };
}

export function parseScene(json: string, limits: CanvasLimits) {
  if (Buffer.byteLength(json) > limits.canvasSceneBytes) throw new OperationError('design_canvas_too_large');
  let value: unknown;
  try { value = JSON.parse(json); }
  catch { throw new OperationError('invalid_design_canvas'); }
  if (value && typeof value === 'object' && 'elements' in value && Array.isArray(value.elements) && value.elements.length > limits.canvasElements) {
    throw new OperationError('design_canvas_too_large');
  }
  const parsed = sceneSchema.safeParse(value);
  if (!parsed.success || new Set(parsed.data.elements.map(e => e.id)).size !== parsed.data.elements.length) throw new OperationError('invalid_design_canvas');
  return parsed.data;
}

export function writeDesignCanvas(previous: string | undefined, scene: ReturnType<typeof parseScene>) {
  const json = JSON.stringify(scene);
  const labels = scene.elements.filter(e => e.type === 'text' && !e.isDeleted)
    .map(e => {
      const label = String(e.rawText ?? e.originalText ?? e.text)
        .replaceAll('%%', '&#37;&#37;')
        .replace(/^([ \t]*)(#{1,6}(?=\s)|`{3,}|~{3,})/gmu, '$1\\$2');
      return `${label} ^${e.id}`;
    }).join('\n\n');
  const section = '## Text Elements\n' + labels + '\n\n';
  const drawing = (encoding: string) => '## Drawing\n```' + encoding + '\n' +
    (encoding === 'compressed-json' ? LZString.compressToBase64(json) : json) + '\n```';
  if (previous === undefined) {
    return '---\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n---\n\n# Excalidraw Data\n\n' +
      section + '%%\n' + drawing('compressed-json') + '\n%%\n';
  }
  const block = drawingBlock(previous);
  const prefix = previous.slice(0, block.index);
  const text = /^## Text Elements[^\S\r\n]*\r?\n([\s\S]*?)(?=^## (?:Embedded Files|Element Links)\s*$|^%%\s*$|(?![\s\S]))/mu;
  const updated = prefix.replace(text, (_match, body: string) => {
    const anchors = [...body.matchAll(/ \^[\w-]+[ \t]*(?:\r?\n|$)/gmu)];
    const last = anchors.at(-1);
    return section + body.slice(last ? last.index + last[0].length : 0).replace(/^\r?\n/u, '');
  });
  return updated + drawing(block[1]!) + previous.slice(block.index + block[0].length);
}

const { advanceEm, fallbackEm, kerningAllowance } = metrics as { advanceEm: Record<string, number>; fallbackEm: number; kerningAllowance: number };
const glyphWidth = (glyph: string) => (advanceEm[glyph] ?? fallbackEm) * (1 + kerningAllowance) * layout.fontSize;
const lineWidth = (line: string) => Array.from(line).reduce((sum, glyph) => sum + glyphWidth(glyph), 0);

// Excalidraw keeps the line breaks it is given, so wrap with the font's own
// advance widths, preferring word boundaries but allowing long unbroken tokens to wrap.
function wrapLine(line: string, maxWidth: number) {
  const glyphs = Array.from(line);
  const rows: string[] = [];
  while (lineWidth(glyphs.join('')) > maxWidth) {
    // The whole line is too wide, so this stops before its end; a row keeps at least one glyph.
    let fit = 1;
    let width = glyphWidth(glyphs[0]!);
    while (width + glyphWidth(glyphs[fit]!) <= maxWidth) width += glyphWidth(glyphs[fit++]!);
    const space = glyphs.slice(0, fit + 1).lastIndexOf(' ');
    rows.push(glyphs.splice(0, space > 0 ? space : fit).join(''));
    if (space > 0) glyphs.shift();
  }
  return [...rows, glyphs.join('')];
}

/**
 * A native Excalidraw scene of stacked text sections, as the practice canvas opens it.
 * Each text element is exactly as wide as its widest line, so its bounds match
 * what Excalidraw renders. Lines wider than the configured maximum wrap there and
 * the element stops auto-resizing, as a width set by hand in Excalidraw would.
 */
export function textCanvas(sections: readonly string[], idPrefix: string) {
  const { fontSize, fontFamily, lineHeight } = layout;
  let y = 0;
  const elements = sections.map((originalText, i) => {
    const rows = originalText.split('\n').flatMap(line => wrapLine(line, layout.maximumTextWidth));
    const text = rows.join('\n');
    const height = rows.length * fontSize * lineHeight;
    const element = { id: `${idPrefix}-${i}`, type: 'text', x: layout.leftMargin, y,
      width: Math.ceil(Math.max(...rows.map(lineWidth))), height, angle: 0,
      strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2,
      strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null,
      index: `a${i.toString(36)}`, roundness: null, seed: i + 1, version: 1,
      versionNonce: i + 1, isDeleted: false, boundElements: null, updated: 0, link: null, locked: false,
      text, fontSize, fontFamily, textAlign: 'left', verticalAlign: 'top', containerId: null,
      originalText, autoResize: text === originalText, lineHeight };
    y += height + layout.sectionGap;
    return element;
  });
  return { type: 'excalidraw', version: 2, source: 'https://github.com/zsviczian/obsidian-excalidraw-plugin',
    elements, appState: { currentItemFontSize: fontSize, theme: 'light', viewBackgroundColor: layout.backgroundColor }, files: {} };
}
