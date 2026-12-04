import { PDFDocument } from 'pdf-lib';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import JSZip from 'jszip';
import { renderAsync } from 'docx-preview';
import html2canvas from 'html2canvas';

GlobalWorkerOptions.workerSrc = worker;
const resources = new URL('./pdf-resources/', document.baseURI);
const loadPdf = data => getDocument({
  data,
  cMapUrl: new URL('cmaps/', resources).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('standard_fonts/', resources).href,
  wasmUrl: new URL('wasm/', resources).href,
  iccUrl: new URL('iccs/', resources).href,
  isEvalSupported: false
});
export const pdfType = 'application/pdf';
export const wordType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
export const fileType = file => ({
  pdf: pdfType, docx: wordType, txt: 'text/plain', md: 'text/plain', csv: 'text/plain', ...imageTypes
})[file.name.split('.').pop().toLowerCase()];

export async function inline(file, mime) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ inline_data: { mime_type: mime, data: reader.result.split(',')[1] } });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function pdfText(file) {
  const loading = loadPdf(await file.arrayBuffer());
  const document = await loading.promise;
  try {
    const pages = [];
    for (let page = 1; page <= document.numPages; page++) {
      const text = await (await document.getPage(page)).getTextContent();
      pages.push({ page, text: text.items.map(item => item.str || '').join(' ') });
    }
    return pages;
  } finally { await loading.destroy(); }
}

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const wordElements = (root, name) => Array.from(root.getElementsByTagNameNS(w, name));
export async function openWord(file) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('invalid_docx');
  const dom = new DOMParser().parseFromString(xml, 'application/xml');
  if (!wordElements(dom, 'body').length) throw new Error('invalid_docx');
  return { zip, dom };
}
export const paragraphText = element => wordElements(element, 't').map(node => node.textContent).join('');

export async function source(file, id) {
  const mime = fileType(file);
  const name = file.name;
  if (mime === pdfType) return { id, name, pages: await pdfText(file), attachment: await inline(file, mime) };
  if (Object.values(imageTypes).includes(mime)) return { id, name, pages: [{ page: 1, text: '' }], attachment: await inline(file, mime) };
  if (mime === wordType) {
    const { dom } = await openWord(file);
    return { id, name, pages: [{ page: null, text: wordElements(dom, 'p').map(paragraphText).join('\n') }] };
  }
  if (mime === 'text/plain') return { id, name, pages: [{ page: null, text: await file.text() }] };
  throw new Error('invalid_file');
}

export function sourceParts(sources, description) {
  return [{ text: description }, ...sources.flatMap(item => [
    { text: JSON.stringify({ id: item.id, name: item.name, pages: item.pages }) },
    ...(item.attachment ? [item.attachment] : [])
  ])];
}

const normalize = text => String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
export function hasSourceWording(text, sources) {
  const worded = normalize(text);
  return !!worded && sources.some(file => file.pages.some(page => normalize(page.text).includes(worded)));
}

export function verifyCitation(citation, sources) {
  const item = sources.find(record => record.id === citation?.source);
  const page = item?.pages.find(entry => entry.page === citation.page);
  const quote = normalize(citation?.quote);
  return item && page && quote.length >= 8 && normalize(page.text).includes(quote)
    ? { name: item.name, page: page.page, quote: citation.quote }
    : null;
}

export async function openSlides(file) {
  if (fileType(file) !== pdfType) throw new Error('study_pdf_only');
  const original = await PDFDocument.load(await file.arrayBuffer());
  let renderer;
  function hasAnnotations(index) {
    return Boolean(original.getPage(index).node.Annots()?.size());
  }
  async function appearance(index) {
    renderer ??= loadPdf(await file.arrayBuffer());
    const page = await (await renderer.promise).getPage(index + 1);
    const originalSize = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(3, 3000 / Math.max(originalSize.width, originalSize.height)) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    const png = canvas.toDataURL('image/png');
    return { png, width: originalSize.width, height: originalSize.height };
  }
  return {
    original, hasAnnotations, appearance,
    async close() { if (renderer) await renderer.destroy(); },
    async single(index) {
      const doc = await PDFDocument.create();
      if (hasAnnotations(index)) {
        const { png, width, height } = await appearance(index);
        const page = doc.addPage([width, height]);
        page.drawImage(await doc.embedPng(png), { x: 0, y: 0, width, height });
      } else {
        const [page] = await doc.copyPages(original, [index]);
        doc.addPage(page);
      }
      return inline(new Blob([await doc.save()], { type: pdfType }), pdfType);
    }
  };
}

function wrap(ctx, text, width, lang) {
  const segmenter = new Intl.Segmenter(lang, { granularity: 'grapheme' });
  return text.split(/\r?\n/).flatMap(paragraph => {
    const lines = [];
    let line = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const { segment } of segmenter.segment(word)) {
        if (line && ctx.measureText(line + segment).width > width) {
          lines.push(line);
          line = '';
        }
        line += segment;
      }
    }
    return [...lines, line];
  });
}
function studyPanel(result) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  let width = 960;
  const margin = 42, step = 36;
  const groups = [
    { label: 'الترجمة العربية', text: result.translation },
    { label: 'الشرح المبسط', text: result.explanation },
    { label: 'شرح الرسومات والمخططات', text: result.figures },
    { label: 'المصطلحات والمعلومات المهمة', text: result.important, red: true }
  ].filter(group => group.text);
  ctx.font = '25px Arial, sans-serif';
  let blocks, height;
  do {
    blocks = groups.map(group => ({ ...group, lines: wrap(ctx, group.text, width - 2 * margin, 'ar') }));
    height = 2 * margin + blocks.reduce((sum, group) => sum + 68 + group.lines.length * step, 0);
    if (height / width < 1.85) break;
    width += 320;
  } while (width <= 3840);
  if (width > 3840) throw new Error('slide_overflow');
  const resolution = Math.min(2, 7500 / Math.max(width, height), Math.sqrt(16000000 / (width * height)));
  canvas.width = Math.ceil(width * resolution);
  canvas.height = Math.ceil(height * resolution);
  const xScale = canvas.width / width;
  const yScale = canvas.height / height;
  ctx.scale(xScale, yScale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  let y = margin + 22;
  for (const group of blocks) {
    ctx.fillStyle = group.red ? '#a31921' : '#17263a';
    ctx.font = 'bold 29px Arial, sans-serif';
    ctx.fillText(group.label, width - margin, y);
    y += 45;
    ctx.font = '25px Arial, sans-serif';
    for (const line of group.lines) {
      ctx.fillText(line, width - margin, y);
      y += step;
    }
    y += 23;
  }
  return { png: canvas.toDataURL('image/png'), width, height };
}

const orientation = page => {
  const degrees = (page.getRotation().angle + 360) % 360;
  if (degrees === 90) return { degrees, width: page.getHeight(), height: page.getWidth(), x: 0, y: page.getWidth() };
  if (degrees === 180) return { degrees, width: page.getWidth(), height: page.getHeight(), x: page.getWidth(), y: page.getHeight() };
  if (degrees === 270) return { degrees, width: page.getHeight(), height: page.getWidth(), x: page.getHeight(), y: 0 };
  return { degrees: 0, width: page.getWidth(), height: page.getHeight(), x: 0, y: 0 };
};

export async function studyPdf(slides, results) {
  const doc = await PDFDocument.create();
  for (const [index, original] of slides.original.getPages().entries()) {
    const panel = studyPanel(results[index]);
    const box = original.getCropBox();
    const layout = orientation({
      getRotation: () => original.getRotation(),
      getWidth: () => box.width,
      getHeight: () => box.height
    });
    const half = Math.max(560, panel.width * 0.55);
    const height = Math.max(390, panel.height * half / panel.width, half * Math.min(1.55, layout.height / layout.width));
    const page = doc.addPage([half * 2, height]);
    const image = await doc.embedPng(panel.png);
    const scale = Math.min(half / layout.width, height / layout.height);
    const stream = original.node.Contents();
    if (slides.hasAnnotations(index)) {
      const annotated = await slides.appearance(index);
      const fit = Math.min(half / annotated.width, height / annotated.height);
      page.drawImage(await doc.embedPng(annotated.png), {
        x: (half - annotated.width * fit) / 2, y: (height - annotated.height * fit) / 2,
        width: annotated.width * fit, height: annotated.height * fit
      });
    } else if (stream) {
      const slide = await doc.embedPage(original, {
        left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height
      });
      page.drawPage(slide, {
        x: (half - layout.width * scale) / 2 + layout.x * scale,
        y: (height - layout.height * scale) / 2 + layout.y * scale,
        xScale: scale, yScale: scale, rotate: original.getRotation().type === 'degrees'
          ? { type: 'degrees', angle: -layout.degrees } : { type: 'degrees', angle: 0 }
      });
    }
    page.drawImage(image, { x: half, y: height - panel.height * half / panel.width, width: half, height: panel.height * half / panel.width });
  }
  doc.setTitle('Thaker Su — Study chapter');
  return new Blob([await doc.save()], { type: pdfType });
}

export async function pdfPreview(blob, container, previousText, nextText) {
  const loading = loadPdf(await blob.arrayBuffer());
  const doc = await loading.promise;
  const nav = document.createElement('div');
  nav.className = 'toolbar';
  const previous = document.createElement('button'), next = document.createElement('button');
  previous.textContent = previousText;
  next.textContent = nextText;
  const counter = document.createElement('span');
  const viewport = document.createElement('div');
  nav.append(previous, counter, next);
  container.append(nav, viewport);
  let number = 1;
  async function draw() {
    previous.disabled = next.disabled = true;
    const page = await doc.getPage(number);
    const canvas = document.createElement('canvas');
    const view = page.getViewport({ scale: 1 });
    const actual = page.getViewport({ scale: Math.min(1920 / view.width, 3500 / view.height) });
    canvas.width = Math.ceil(actual.width);
    canvas.height = Math.ceil(actual.height);
    canvas.style.width = '100%';
    canvas.setAttribute('aria-label', String(number));
    await page.render({ canvas, viewport: actual }).promise;
    viewport.replaceChildren(canvas);
    counter.textContent = number + ' / ' + doc.numPages;
    previous.disabled = number === 1;
    next.disabled = number === doc.numPages;
  }
  previous.onclick = () => { number--; void draw(); };
  next.onclick = () => { number++; void draw(); };
  await draw();
  return () => { void loading.destroy().catch(() => {}); };
}

export async function previewWord(blob, container) {
  container.classList.add('docx-preview');
  await renderAsync(blob, container, undefined, { breakPages: true, useBase64URL: true, renderAltChunks: false });
}
export async function wordPdf(container) {
  const pages = container.querySelectorAll('.docx-wrapper > section');
  if (!pages.length) throw new Error('invalid_docx');
  const pdf = await PDFDocument.create();
  for (const section of pages) {
    const canvas = await html2canvas(section, { backgroundColor: '#ffffff', scale: 1.6, logging: false, windowWidth: Math.max(1200, section.scrollWidth) });
    const image = await pdf.embedPng(canvas.toDataURL('image/png'));
    const width = section.offsetWidth * 0.75;
    const height = section.offsetHeight * 0.75;
    const page = pdf.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  return new Blob([await pdf.save()], { type: pdfType });
}
