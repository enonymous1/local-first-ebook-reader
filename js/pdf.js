// Direct PDF.js integration. The release build is vendored under
// vendor/pdfjs-6.5.438 (Apache-2.0, license included there) and loaded
// lazily so EPUB-only sessions never pay for it. No CDN, no scripting or
// XFA execution from PDF content.
const VENDOR_BASE = new URL('../vendor/pdfjs-6.5.438/', import.meta.url);
let pdfjsPromise = null;

export async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(new URL('lib/pdf.min.mjs?v=0.4.0', VENDOR_BASE).href)
      .then((pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc =
          new URL('lib/pdf.worker.min.mjs?v=0.4.0', VENDOR_BASE).href;
        return pdfjs;
      });
  }
  return pdfjsPromise;
}

function textFromContent(content) {
  let text = '';
  for (const item of content?.items || []) {
    if (!item || typeof item.str !== 'string') continue;
    text += item.str;
    text += item.hasEOL ? '\n' : ' ';
  }
  return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

async function resolveDestination(pdf, dest) {
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const ref = explicit[0];
    if (Number.isInteger(ref)) return ref;
    return await pdf.getPageIndex(ref);
  } catch {
    return null;
  }
}

async function flattenOutline(pdf, items, depth = 0, out = []) {
  for (const item of items || []) {
    const pageIndex = await resolveDestination(pdf, item.dest);
    out.push({
      label: String(item.title || 'Untitled section').trim(),
      pageIndex,
      page: pageIndex == null ? null : pageIndex + 1,
      depth,
      url: typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : '',
    });
    if (item.items?.length) await flattenOutline(pdf, item.items, depth + 1, out);
  }
  return out;
}

export class PdfBook {
  constructor(pdfjs, pdf, metadata, outline, loadingTask) {
    this.pdfjs = pdfjs;
    this.pdf = pdf;
    this.metadata = metadata;
    this.outline = outline;
    this.loadingTask = loadingTask;
    this.pageCount = pdf.numPages;
    this.textCache = new Map();
    this.renderTask = null;
    this.textLayer = null;
  }

  static async open(bytes) {
    const pdfjs = await loadPdfJs();
    const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
    const loadingTask = pdfjs.getDocument({
      data,
      cMapUrl: new URL('cmaps/', VENDOR_BASE).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('standard_fonts/', VENDOR_BASE).href,
      wasmUrl: new URL('wasm/', VENDOR_BASE).href,
      iccUrl: new URL('iccs/', VENDOR_BASE).href,
      enableXfa: false,
      isEvalSupported: false,
      useSystemFonts: true,
    });
    let pdf;
    try {
      pdf = await loadingTask.promise;
    } catch (error) {
      if (error?.name === 'PasswordException') {
        throw new Error('This PDF is password protected or DRM locked. This reader handles DRM-free files only, so the book was not imported.');
      }
      throw new Error(`PDF.js could not open this PDF (${error?.message || error}).`);
    }
    let info = {};
    try {
      info = (await pdf.getMetadata())?.info || {};
    } catch {
      info = {};
    }
    const metadata = {
      title: String(info.Title || '').trim(),
      author: String(info.Author || '').trim(),
      language: String(info.Language || '').trim(),
      identifier: '',
    };
    let outline = [];
    try {
      outline = await flattenOutline(pdf, await pdf.getOutline());
    } catch {
      outline = [];
    }
    return new PdfBook(pdfjs, pdf, metadata, outline, loadingTask);
  }

  async pageText(pageNumber) {
    if (this.textCache.has(pageNumber)) return this.textCache.get(pageNumber);
    const page = await this.pdf.getPage(pageNumber);
    const text = textFromContent(await page.getTextContent());
    this.textCache.set(pageNumber, text);
    return text;
  }

  async sampleHasText(maxPages = 12) {
    const count = Math.min(this.pageCount, maxPages);
    for (let page = 1; page <= count; page += 1) {
      if ((await this.pageText(page)).replace(/\s/g, '').length >= 20) return true;
    }
    return false;
  }

  async textSections(onProgress) {
    const sections = [];
    for (let page = 1; page <= this.pageCount; page += 1) {
      sections.push({
        label: `Page ${page}`,
        href: '',
        spineIndex: page - 1,
        page,
        text: await this.pageText(page),
      });
      if (onProgress && (page % 20 === 0 || page === this.pageCount)) {
        onProgress(page, this.pageCount);
      }
    }
    return sections;
  }

  async renderPage(pageNumber, canvas, textContainer, {
    availableWidth, availableHeight, zoomMode = 'fit-width', scale = 1,
  }) {
    if (this.renderTask) {
      try { this.renderTask.cancel(); } catch { /* already finished */ }
    }
    if (this.textLayer) {
      try { this.textLayer.cancel(); } catch { /* already finished */ }
      this.textLayer = null;
    }
    const page = await this.pdf.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const fitWidthScale = Math.max(0.1, (availableWidth - 24) / baseViewport.width);
    const fitPageScale = Math.min(
      fitWidthScale,
      Math.max(0.1, (availableHeight - 24) / baseViewport.height),
    );
    const cssScale = zoomMode === 'custom' ? scale
      : zoomMode === 'fit-page' ? fitPageScale : fitWidthScale;
    const viewport = page.getViewport({ scale: cssScale });
    const outputScale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(viewport.width * outputScale);
    canvas.height = Math.floor(viewport.height * outputScale);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const transform = outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0];
    this.renderTask = page.render({
      canvas,
      viewport,
      transform,
      annotationMode: this.pdfjs.AnnotationMode.DISABLE,
    });
    await this.renderTask.promise;
    const textContent = await page.getTextContent();
    const text = textFromContent(textContent);
    this.textCache.set(pageNumber, text);
    textContainer.innerHTML = '';
    textContainer.style.width = `${Math.floor(viewport.width)}px`;
    textContainer.style.height = `${Math.floor(viewport.height)}px`;
    textContainer.style.setProperty('--scale-factor', String(cssScale));
    let hasText = text.replace(/\s/g, '').length >= 5;
    if (hasText) {
      this.textLayer = new this.pdfjs.TextLayer({
        textContentSource: textContent,
        container: textContainer,
        viewport,
      });
      await this.textLayer.render();
    }
    return { viewport, scale: cssScale, text, hasText };
  }

  async thumbnail(pageNumber, width = 144) {
    const page = await this.pdf.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({
      canvas,
      viewport,
      annotationMode: this.pdfjs.AnnotationMode.DISABLE,
    }).promise;
    return canvas;
  }

  async coverBytes() {
    const canvas = await this.thumbnail(1, 480);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) return null;
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()),
      mediaType: 'image/jpeg',
    };
  }

  async destroy() {
    if (this.renderTask) {
      try { this.renderTask.cancel(); } catch { /* already finished */ }
    }
    await this.loadingTask.destroy().catch(() => {});
  }
}
