import JSZip from 'jszip';
import { openWord, paragraphText, wordElements, wordType } from './documents.js';

const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const xmlSpace = 'http://www.w3.org/XML/1998/namespace';
const identity = ['TITLE', 'STUDENT_NAME', 'STUDENT_ID'];
const marker = /\{\{\s*([\w-]+)\s*\}\}/g;

function fillParagraph(dom, paragraph, value) {
  const texts = wordElements(paragraph, 't');
  if (!texts.length) {
    const run = dom.createElementNS(ns, 'w:r');
    const text = dom.createElementNS(ns, 'w:t');
    paragraph.append(run);
    run.append(text);
    texts.push(text);
  }
  for (const text of texts) text.textContent = '';
  const target = texts[0];
  const [first, ...more] = value.split(/\r?\n/);
  target.setAttributeNS(xmlSpace, 'xml:space', 'preserve');
  target.textContent = first;
  let after = target;
  for (const line of more) {
    const br = dom.createElementNS(ns, 'w:br');
    const text = dom.createElementNS(ns, 'w:t');
    text.setAttributeNS(xmlSpace, 'xml:space', 'preserve');
    text.textContent = line;
    after.after(br, text);
    after = text;
  }
  if (/[\u0600-\u06ff]/.test(value)) {
    let properties = wordElements(paragraph, 'pPr')[0];
    if (!properties) {
      properties = dom.createElementNS(ns, 'w:pPr');
      paragraph.prepend(properties);
    }
    if (!wordElements(properties, 'bidi').length) {
      const bidi = dom.createElementNS(ns, 'w:bidi');
      const following = Array.from(properties.children).find(child =>
        ['adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'outlineLvl', 'pPrChange'].includes(child.localName));
      properties.insertBefore(bidi, following || null);
    }
  }
}

export async function templateTargets(file) {
  if (!file) return [];
  const { dom } = await openWord(file);
  return wordElements(dom, 'p').flatMap((paragraph, index) => {
    const text = paragraphText(paragraph).trim();
    const slots = Array.from(text.matchAll(marker), match => match[1]).filter(slot => !identity.includes(slot));
    if (slots.length) return slots.map(slot => ({ id: 'slot-' + slot, label: slot, index }));
    const style = wordElements(paragraph, 'pStyle')[0]?.getAttributeNS(ns, 'val');
    return text && (/heading|titre|عنوان/i.test(style || '') || wordElements(paragraph, 'outlineLvl').length)
      ? [{ id: 'heading-' + index, label: text, index }]
      : [];
  }).filter((target, index, all) => all.findIndex(item => item.id === target.id) === index);
}

async function emptyWord() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="' + ns + '"><w:body><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
  return new File([await zip.generateAsync({ type: 'blob' })], 'report.docx');
}

export async function exportWord(template, report, targets, labels) {
  const { dom, zip } = await openWord(template || await emptyWord());
  const paragraphs = wordElements(dom, 'p');
  const body = wordElements(dom, 'body')[0];
  const end = wordElements(body, 'sectPr').at(-1);
  const append = (text, heading = false) => {
    const paragraph = dom.createElementNS(ns, 'w:p');
    body.insertBefore(paragraph, end?.parentNode === body ? end : null);
    fillParagraph(dom, paragraph, text);
    if (heading) {
      const run = wordElements(paragraph, 'r')[0];
      const properties = dom.createElementNS(ns, 'w:rPr');
      properties.append(dom.createElementNS(ns, 'w:b'));
      run.prepend(properties);
    }
  };
  const slots = new Map([
    ['TITLE', report.title], ['STUDENT_NAME', report.student], ['STUDENT_ID', report.studentId],
    ...report.sections.filter(section => section.id.startsWith('slot-')).map(section => [section.id.slice(5), section.text]),
    ['REFERENCES', report.references.join('\n')]
  ]);
  const found = new Set();
  for (const paragraph of paragraphs) {
    const original = paragraphText(paragraph);
    const translated = original.replace(marker, (match, key) => {
      if (!slots.has(key)) return match;
      found.add(key);
      return slots.get(key);
    });
    if (translated !== original) fillParagraph(dom, paragraph, translated);
  }
  const targetMap = new Map(targets.map(target => [target.id, target]));
  for (const key of identity) if (!found.has(key) && slots.get(key)) append(slots.get(key), key === 'TITLE');
  for (const section of report.sections) {
    const target = targetMap.get(section.id);
    if (section.id.startsWith('slot-') && target) continue;
    const heading = target && paragraphs[target.index];
    if (!heading) {
      append(section.title, true);
      append(section.text);
      continue;
    }
    const following = heading.nextElementSibling;
    const blank = following?.localName === 'p' && !paragraphText(following).trim() && !wordElements(following, 'drawing').length;
    const paragraph = blank ? following : dom.createElementNS(ns, 'w:p');
    if (!blank) heading.after(paragraph);
    fillParagraph(dom, paragraph, section.text);
  }
  if (report.references.length && !found.has('REFERENCES')) {
    append(labels.references, true);
    for (const reference of report.references) append(reference);
  }
  zip.file('word/document.xml', new XMLSerializer().serializeToString(dom));
  return new Blob([await zip.generateAsync({ type: 'uint8array' })], { type: wordType });
}
