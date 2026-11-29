// OCR in the limenn Mac app: Apple's Vision framework recognises the text on this Mac (no Tesseract needed).
// PDF pages are rendered here with pdf.js and handed over as PNG; image files go over as they are.
import { macOcr } from '../host/mac';
import { cleanOcr } from './clean';

const TARGET_DPI = 300;
const MAX_SIDE = 5000;

async function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('Could not render the page for text recognition');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function ocrPdfPage(page: any, onProgress?: (frac: number) => void): Promise<string> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(TARGET_DPI / 72, MAX_SIDE / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // intent 'print': the display path waits for requestAnimationFrame, which a hidden view may never fire.
  await page.render({ canvasContext: ctx, canvas, viewport, intent: 'print' }).promise;
  try {
    onProgress?.(0.1);
    const text = await macOcr(await canvasPng(canvas));
    onProgress?.(1);
    return cleanOcr(text);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function ocrImageFile(bytes: Uint8Array, _name: string, onProgress?: (frac: number) => void): Promise<string> {
  onProgress?.(0.1);
  const text = await macOcr(bytes);
  onProgress?.(1);
  return cleanOcr(text);
}
