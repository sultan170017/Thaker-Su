import { sourceParts } from './documents.js';
import { generate } from './tasks.js';
async function lookupReference(doi) {
  const response = await fetch('https://api.crossref.org/works/' + encodeURIComponent(doi), {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  });
  if (!response.ok) return null;
  const item = (await response.json()).message;
  if (item?.DOI?.toLowerCase() !== doi.toLowerCase() || !item.title?.[0]) return null;
  return {
    title: item.title[0],
    authors: (item.author || []).slice(0, 20).map(person => [person.family, person.given].filter(Boolean).join(', ')).filter(Boolean),
    year: item.published?.['date-parts']?.[0]?.[0] || null,
    journal: item['container-title']?.[0] || '',
    url: 'https://doi.org/' + item.DOI.split('/').map(encodeURIComponent).join('/')
  };
}

async function referencesFor(files, draft, analysis) {
  const rules = analysis.requirements.map(item => item.rule).join(' ');
  const numbered = /IEEE|Vancouver/i.test(rules);
  const authorYear = /\bAPA\b|Harvard/i.test(rules);
  const used = new Set(draft.usedSources);
  for (const section of draft.sections) {
    for (const id of String(section?.text || '').matchAll(/\[(SOURCES-\d+)\]/g)) used.add(id[1]);
  }
  return Promise.all(files.filter(file => used.has(file.id)).map(async (file, index) => {
    const document = [file.name, ...file.pages.map(page => page.text)].join(' ');
    const dois = [...new Set(Array.from(document.matchAll(/(?:https?:\/\/(?:dx\.)?doi\.org\/|\bdoi\s*:\s*)(10\.\d{4,9}\/[-A-Za-z0-9._;()/:+]+)/gi),
      match => match[1].replace(/[.;,]+$/, '')))].slice(0, 3);
    const candidates = await Promise.all(dois.map(doi => lookupReference(doi).catch(() => null)));
    const normalized = document.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
    const verified = candidates.find(item => item && normalized.includes(item.title.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase()));
    const label = numbered ? String(index + 1) : file.id;
    if (!verified) return { id: file.id, citation: '[' + label + ']', text: '[' + label + '] ' + file.name };
    const year = verified.year || 'n.d.';
    const authors = verified.authors.join('; ');
    const publication = [verified.title, verified.journal].filter(Boolean).join('. ');
    const identity = authors || verified.title;
    return {
      id: file.id,
      citation: authorYear ? '(' + (verified.authors[0]?.split(',')[0] || verified.title) +
        (verified.authors.length > 1 ? ' et al.' : '') + ', ' + year + ')' : '[' + label + ']',
      text: authorYear ? identity + ' (' + year + '). ' + publication + '. ' + verified.url :
        '[' + label + '] ' + identity + '. ' + publication + ', ' + year + '. ' + verified.url
    };
  }));
}


export async function analyzeReport(model, files, targets, form) {
  const inputs = [...sourceParts(files.refs, 'REPORT REQUIREMENTS'), ...sourceParts(files.template, 'ORIGINAL TEMPLATE')];
  const analysis = await generate(model, `Analyze the instructor files before drafting. Extract each independent required content, formatting, length and citation rule. Return JSON {requirements:[{id:string,rule:string}],sections:[{id:string,title:string}]}. Use language ${form.lang}. Keep this original template section order and IDs when there are template targets: ${JSON.stringify(targets)}. User instructions: ${form.instructions}.`, inputs);
  if (!Array.isArray(analysis?.requirements) || !analysis.requirements.length ||
      analysis.requirements.some(item => typeof item?.rule !== 'string' || !item.rule.trim()) ||
      (!targets.length && (!Array.isArray(analysis.sections) || !analysis.sections.length ||
        analysis.sections.some(item => typeof item?.title !== 'string' || !item.title.trim())))) throw new Error('invalid_response');
  return {
    requirements: analysis.requirements.map((item, index) => ({ id: String(index + 1), rule: item.rule })),
    sections: targets.length ? targets.map(target => ({ id: target.id, title: target.label })) :
      analysis.sections.map((item, index) => ({ id: 'section-' + (index + 1), title: item.title }))
  };
}

export async function draftReport(model, analysis, files, form) {
  const inputs = sourceParts(files.sources, 'ACADEMIC SOURCES WITH ID');
  const draft = await generate(model, `Draft the university report in ${form.lang}. Title: ${form.title}. Use only the supplied sources for claims. Use [source ID] as inline citation where required. Never fabricate data, a website, a DOI, an author or an experiment. Explicitly flag missing data. Follow all feasible requirements and retain exact section IDs and order from this analysis: ${JSON.stringify(analysis)}.
Return JSON {sections:[{id:string,text:string}], usedSources:string[]}. Text must be plain paragraphs, without Markdown. Do not duplicate title or student information.`, inputs);
  if (!Array.isArray(draft?.sections) || draft.sections.length !== analysis.sections.length || !Array.isArray(draft.usedSources)) throw new Error('invalid_response');
  const sections = analysis.sections.map(item => {
    const section = draft.sections.find(entry => entry?.id === item.id);
    if (typeof section?.text !== 'string' || !section.text.trim()) throw new Error('invalid_response');
    return { ...item, text: section.text };
  });
  const references = await referencesFor(files.sources, draft, analysis);
  const citations = new Map(references.map(reference => [reference.id, reference.citation]));
  for (const section of sections) {
    section.text = section.text.replace(/\[(SOURCES-\d+)\]/g, (_, id) => citations.get(id) || (form.lang === 'ar' ? '[مرجع غير متاح]' : '[source unavailable]'));
  }
  return { title: form.title, student: form.student, studentId: form.studentId, sections, references: references.map(item => item.text) };
}

export async function reviewReport(model, analysis, report, targets, lang) {
  const verdict = await generate(model, `Audit each requirement independently in ${lang}. Mark complete only when the supplied draft and known template targets directly demonstrate it. Treat formatting, measured page length and external-link verification as unconfirmed unless given direct evidence. Do not fabricate compliance. Each complete row must quote a literal nontrivial excerpt from the draft. Return JSON array {id:string,complete:boolean,evidence:string,note:string}. Rules: ${JSON.stringify(analysis.requirements)}. Available targets: ${JSON.stringify(targets)}. Draft: ${JSON.stringify(report)}`);
  if (!Array.isArray(verdict)) throw new Error('invalid_response');
  const rendered = [report.title, report.student, report.studentId, ...report.sections.map(section => section.text), ...report.references].join('\n');
  return analysis.requirements.map(rule => {
    const item = verdict.find(entry => entry?.id === rule.id);
    const evidence = typeof item?.evidence === 'string' && item.evidence.trim().length >= 8 && rendered.includes(item.evidence.trim()) ? item.evidence.trim() : '';
    return { ...rule, complete: item?.complete === true && !!evidence, evidence, note: typeof item?.note === 'string' ? item.note : '' };
  });
}
