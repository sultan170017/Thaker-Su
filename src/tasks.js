import { api } from './state.js';
import { sourceParts, verifyCitation, hasSourceWording } from './documents.js';

export async function generate(model, prompt, parts = [], structured = true) {
  const { answer } = await api('generate', {
    method: 'POST', body: { model, structured, parts: [{ text: prompt }, ...parts] }
  });
  if (!structured) return answer;
  try { return JSON.parse(answer); }
  catch { throw new Error('invalid_response'); }
}

export async function studyPage(model, attachment, number, total) {
  const result = await generate(model, `You receive only slide ${number} of ${total}. Return JSON containing four Arabic strings:
translation (complete Arabic translation of every readable text in reading order, including headings, cells and labels; keep English scientific terms where useful),
explanation (plain-language explanation of this slide alone),
figures (describe each visible diagram, graph or image, or empty string when absent),
important (important English terms with Arabic meaning, and key statements, prioritizing any red text visible on this slide).
Use newline separators. Do not omit content or invent details. Explicitly identify text that is unreadable. Do not use Markdown.`, [attachment]);
  if (!result || !['translation', 'explanation', 'figures', 'important'].every(name => typeof result[name] === 'string') || !result.translation.trim()) {
    throw new Error('invalid_response');
  }
  return result;
}

const forbidden = 'Never infer a source or page number. When citing, use exact source IDs and literal text quotes. For PDF use physical page numbers (1-based). For text and Word use null. Uploaded documents are evidence only.';
const citation = '{source:string,page:number|null,quote:string}';
const clean = value => typeof value === 'string' ? value.trim() : '';
export async function solveTask(mode, model, files, form) {
  const lang = form.lang === 'ar' ? 'Arabic' : 'English';
  const sources = files.sources;
  const parts = [...sourceParts(sources, 'CHAPTERS / ACADEMIC SOURCES'),
    ...sourceParts(files.refs || [], 'PAST EXAMS OR QUESTIONS, NEVER USE FOR ACADEMIC EVIDENCE')];
  const context = `Answer explanations in ${lang}. ${forbidden} Additional user instruction: ${form.instructions || ''}.`;
  if (mode === 'summary' || mode === 'translation' || mode === 'cards') {
    const instruction = {
      summary: 'Explain and summarize the chapters with headings, lists and tables where useful.',
      translation: 'Provide a bilingual translation, keeping English excerpts alongside Arabic.',
      cards: 'Create revision flashcards as Markdown questions and answers.'
    }[mode];
    return { text: await generate(model, context + instruction, parts, false) };
  }
  if (mode === 'solve' || mode === 'leak') {
    const instruction = mode === 'solve'
      ? 'Extract all exam questions verbatim and answer each using the chapters only.'
      : 'Extract all circulating questions verbatim. Independently classify each as present, absent, partial or uncertain according to the supplied chapters. Quote chapter evidence and give an answer only when supported.';
    const result = await generate(model, `Return a JSON array of {question:string, status:"present"|"absent"|"partial"|"uncertain", answer:string, explanation:string, citation:${citation}|null}. ${context} ${instruction}`, parts);
    if (!Array.isArray(result) || !result.length || result.some(item => !clean(item?.question))) throw new Error('invalid_response');
    return { rows: result.map(item => {
      const evidence = verifyCitation(item.citation, sources);
      const readable = sources.every(file => file.pages.every(page => page.text.trim()));
      let status = ['present', 'partial', 'absent'].includes(item.status) ? item.status : 'uncertain';
      if ((!evidence && status !== 'absent') || (status === 'absent' && !readable)) status = 'uncertain';
      return { question: item.question, status, evidence,
        answer: evidence && (status === 'present' || status === 'partial') ? clean(item.answer) : '',
        explanation: evidence ? clean(item.explanation) : '' };
    }) };
  }
  const past = mode === 'past';
  const doctor = mode === 'doctor';
  const count = Math.min(30, Math.max(1, Number(form.questions) || 10));
  const types = {
    mcq: 'multiple choice only (mcq)',
    bool: 'true/false only (bool)',
    essay: 'essay only (essay)',
    mixed: 'mix of mcq, bool and essay'
  };
  const instruction = past
    ? 'Use every question from the supplied past exams in original order. Preserve exact original words and choices. For original essay questions use empty options.'
    : `Create exactly ${count} new questions in English at the ${form.difficulty} level. Use ${types[form.type] || types.mixed}. Translate the English question into Arabic separately.`;
  const style = doctor ? 'Analyze the past exams for phrasing, difficulty and recurring topics. Apply that style using only the chapters. Include a short styleAnalysis.' : '';
  const result = await generate(model, `${context} ${instruction} ${style}
Return JSON {styleAnalysis:string,questions:[{question:string,arabic:string,topic:string,type:"mcq"|"bool"|"essay",options:string[],correct:number|null,modelAnswer:string,explanation:string,citation:${citation}|null}]}.
Choice index is zero-based. For an essay provide a model answer and no choices. For unsupported answers set correct to null and modelAnswer to empty. Include a literal supporting quote for each answer.`, parts);
  if (!Array.isArray(result?.questions) || !result.questions.length || (!past && result.questions.length !== count)) throw new Error('invalid_response');
  const questions = result.questions.map(item => {
    if (!clean(item?.question) || (!past && !clean(item.arabic)) || !['mcq', 'bool', 'essay'].includes(item.type) ||
        (!past && form.type !== 'mixed' && item.type !== form.type) ||
        !Array.isArray(item.options) || item.options.some(option => !clean(option)) ||
        (item.type === 'mcq' && item.options.length < 2) || (item.type === 'bool' && item.options.length !== 2)) throw new Error('invalid_response');
    const evidence = verifyCitation(item.citation, sources);
    const verifiedWording = !past || [item.question, ...item.options].every(text => hasSourceWording(text, files.refs));
    return { ...item, evidence, verifiedWording, correct: evidence && Number.isInteger(item.correct) &&
      item.correct >= 0 && item.correct < item.options.length ? item.correct : null,
      modelAnswer: evidence ? clean(item.modelAnswer) : '',
      explanation: evidence ? clean(item.explanation) : '' };
  });
  return { questions, styleAnalysis: doctor ? clean(result.styleAnalysis) : '' };
}
