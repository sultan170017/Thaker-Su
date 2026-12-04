import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import JSZip from 'jszip';

test('local study resumes after reload, original slides survive export, quizzes and reports work', { timeout: 150000 }, async context => {
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  context.after(() => vite.close());
  const url = 'http://127.0.0.1:' + vite.httpServer.address().port;
  const key = 'fixture-gemini-key';
  const slidesCalled = [];
  let failPage = true;
  async function google(route) {
    const request = route.request();
    assert.equal(request.headers()['x-goog-api-key'], key);
    assert.ok(!request.url().includes(key));
    const reply = (data, status = 200, headers = {}) => route.fulfill({ json: data, status, headers });
    if (request.method() === 'GET') return reply({ models: [
      { name: 'models/gemini-fixture', displayName: 'Fixture', supportedGenerationMethods: ['generateContent'] }
    ] });
    const payload = request.postDataJSON();
    const prompt = payload.contents[0].parts[0].text;
    const slide = /slide (\d+) of 30/.exec(prompt);
    const quote = 'Mitochondria make ATP';
    const citation = { source: 'SOURCES-1', page: 1, quote };
    let value;
    if (prompt.includes('Compare the student answer')) {
      value = { correct: true, feedback: 'Supported by the chapter.' };
    } else if (prompt.includes('essay only')) {
      value = { questions: [{
        question: 'Explain how ATP is made.', arabic: 'اشرح كيف يُنتج ATP.', type: 'essay',
        options: [], correct: null, modelAnswer: 'Mitochondria make ATP.', explanation: 'ATP synthesis',
        topic: 'Cell', citation
      }] };
    } else if (slide) {
      const index = Number(slide[1]);
      slidesCalled.push(index);
      if (index === 3 && failPage) {
        failPage = false;
        return reply({}, 429, { 'Retry-After': '1' });
      }
      assert.equal((await PDFDocument.load(Buffer.from(payload.contents[0].parts[1].inline_data.data, 'base64'))).getPageCount(), 1);
      value = { translation: 'تنتج الميتوكوندريا الطاقة ATP.', explanation: 'شرح مبسط للشريحة.', figures: 'مخطط يوضح إنتاج الطاقة.', important: 'ATP — أدينوسين ثلاثي الفوسفات' };
    } else if (prompt.includes('Analyze the instructor files')) {
      value = { requirements: [{ id: '1', rule: 'Mention ATP' }], sections: [{ id: 'slot-MAIN', title: 'Main' }] };
    } else if (prompt.includes('Draft the university report')) {
      value = { sections: [{ id: 'slot-MAIN', text: 'تنتج الميتوكوندريا الطاقة ATP [SOURCES-1].' }], usedSources: ['SOURCES-1'] };
    } else if (prompt.includes('Audit each requirement')) {
      value = [{ id: '1', complete: true, evidence: 'تنتج الميتوكوندريا الطاقة', note: 'Verified in draft' }];
    } else if (prompt.includes('circulating questions') || prompt.includes('answer each')) {
      value = [{ question: 'What makes ATP?', status: 'present', answer: 'Mitochondria', explanation: 'Supported', citation }];
    } else {
      value = { styleAnalysis: 'Short direct questions', questions: [{
        question: 'Which organelle makes ATP?', arabic: 'أي عضية تنتج ATP؟', type: 'mcq',
        options: ['Mitochondria', 'Nucleus'], correct: 0, modelAnswer: '', explanation: 'ATP synthesis', topic: 'Cell', citation
      }] };
    }
    return reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{
      text: payload.generationConfig.responseMimeType ? JSON.stringify(value) : '### Study notes\n\n**ATP** synthesis'
    }] } }] });
  }
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    args: ['--no-sandbox']
  });
  context.after(() => browser.close());
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 30; i++) {
    const slide = pdf.addPage([360, 225]);
    slide.drawRectangle({ x: 30, y: 55, width: 130, height: 70, color: rgb(1, 0, 0) });
    slide.drawText('Mitochondria make ATP - slide ' + (i + 1), { x: 30, y: 150, size: 15 });
  }
  const file = { name: 'chapter.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('https://generativelanguage.googleapis.com/**', google);
  async function enterKey(tab) {
    await tab.locator('#openSettings').click();
    await tab.locator('#apiKey').fill(key);
    await tab.locator('#profile button[type=submit]').click();
    await tab.locator('#settings').waitFor({ state: 'hidden' });
    const storage = await tab.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    assert.ok(!storage.includes(key));
  }
  const status = page.locator('#notice');
  await page.goto(url);
  await enterKey(page);
  assert.equal(await page.locator('#tiles button').count(), 6);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.locator('#checks button').first().click();
  await page.locator('#tiles button').nth(0).click();
  await page.locator('[name=sources]').setInputFiles(file);
  await page.locator('#run').click();
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('Gemini'));
  assert.match(await status.textContent(), /Gemini/);
  assert.deepEqual(slidesCalled, [1, 2, 3]);
  const tablet = page;
  await tablet.setViewportSize({ width: 820, height: 1180 });
  await tablet.reload();
  assert.equal(await tablet.locator('#checks button').first().getAttribute('aria-pressed'), 'true');
  await tablet.locator('#tiles button').nth(0).click();
  await tablet.locator('#resume').click();
  await tablet.waitForFunction(() => document.querySelector('#notice').textContent.includes('مفتاح Gemini'));
  assert.deepEqual(slidesCalled, [1, 2, 3]);
  await enterKey(tablet);
  await tablet.locator('#resume').click();
  await tablet.locator('#output canvas').waitFor({ timeout: 95000 });
  assert.match(await tablet.locator('#jobStatus').textContent(), /30 \/ 30/);
  assert.deepEqual(slidesCalled, [1, 2, 3, ...Array.from({ length: 28 }, (_, i) => i + 3)]);
  const [download] = await Promise.all([tablet.waitForEvent('download'), tablet.getByRole('button', { name: 'تحميل PDF', exact: true }).click()]);
  const study = await PDFDocument.load(readFileSync(await download.path()));
  assert.equal(study.getPageCount(), 30);
  assert.ok(study.getPage(0).getWidth() > study.getPage(0).getHeight());
  const redAndArabic = await tablet.locator('#output canvas').evaluate(canvas => {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let redLeft = 0, inkRight = 0;
    for (let i = 0; i < data.length; i += 4) {
      const col = (i / 4) % canvas.width;
      if (col < canvas.width / 2 && data[i] > 230 && data[i + 1] < 30) redLeft++;
      if (col > canvas.width / 2 && data[i] < 170 && data[i + 1] < 100 && data[i + 2] < 120) inkRight++;
    }
    return [redLeft, inkRight];
  });
  assert.ok(redAndArabic.every(count => count > 100), redAndArabic.join(','));
  await tablet.locator('#output canvas').screenshot({ path: '/tmp/thaker-study-preview.png' });

  const refs = { name: 'exam.txt', mimeType: 'text/plain', buffer: Buffer.from('Which organelle makes ATP?') };
  async function start(section, selected) {
    await tablet.locator('#tiles button').nth(section).click();
    if (selected) await tablet.locator('#mode').selectOption(selected);
    await tablet.locator('[name=sources]').setInputFiles(file);
    if (await tablet.locator('[name=refs]').count()) await tablet.locator('[name=refs]').setInputFiles(refs);
    if (await tablet.locator('[name=questions]').count()) {
      await tablet.locator('[name=questions]').fill('1');
      await tablet.locator('[name=type]').selectOption('mcq');
    }
  }
  for (const [section, mode] of [[1,'solve'], [3,'leak']]) {
    await start(section, mode);
    await tablet.locator('#run').click();
    await tablet.getByText('Mitochondria make ATP', { exact: true }).waitFor();
  }
  for (const [section, mode] of [[1,'past'], [2,'doctor'], [4,'practice']]) {
    await start(section, mode);
    await tablet.locator('#run').click();
    await tablet.locator('#output button.option').nth(1).waitFor({ timeout: 10000 }).catch(async error => {
      throw new Error(mode + ': ' + await tablet.locator('#notice').textContent(), { cause: error });
    });
    assert.equal(await tablet.getByText('ATP synthesis', { exact: true }).count(), 0);
    await tablet.locator('#output button.option').nth(1).click();
    await tablet.getByRole('button', { name: 'عرض النتيجة', exact: true }).click();
    await tablet.getByRole('button', { name: 'أعد الأسئلة الخاطئة', exact: true }).click();
    assert.equal(await tablet.locator('#output button.option').count(), 2);
  }

  await start(4, 'practice');
  await tablet.locator('[name=type]').selectOption('essay');
  await tablet.locator('#run').click();
  await tablet.locator('#output textarea').fill('Mitochondria make ATP.');
  await tablet.getByRole('button', { name: 'إرسال الإجابة' }).click();
  await tablet.getByText('Supported by the chapter.', { exact: true }).waitFor();

  for (const mode of ['summary', 'translation', 'cards']) {
    await start(0, mode);
    await tablet.locator('#run').click();
    await tablet.locator('#output h3').getByText('Study notes').waitFor();
    assert.equal(await tablet.locator('#output strong').textContent(), 'ATP');
  }

  await start(5, 'report');
  await tablet.route('https://api.crossref.org/works/**', route => {
    assert.equal(route.request().headers()['x-goog-api-key'], undefined);
    return route.fulfill({ json: { message: {
      DOI: '10.1234/example', title: ['Example ATP chapter'], 'container-title': ['Fixture Journal']
    } } });
  });
  await tablet.locator('[name=sources]').setInputFiles({
    name: 'chapter.txt', mimeType: 'text/plain',
    buffer: Buffer.from('Example ATP chapter. Mitochondria make ATP. DOI: 10.1234/example')
  });
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{{TITLE}}</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{{MAIN}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>');
  await tablet.locator('[name=template]').setInputFiles({ name: 'template.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await tablet.locator('[name=title]').fill('تقرير جامعي');
  await tablet.locator('#run').click();
  const [word] = await Promise.all([tablet.waitForEvent('download'), tablet.getByRole('button', { name: 'تحميل Word', exact: true }).click()]);
  const saved = await JSZip.loadAsync(readFileSync(await word.path()));
  const xml = await saved.file('word/document.xml').async('string');
  assert.match(xml, /تنتج الميتوكوندريا/);
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /https:\/\/doi.org\/10.1234\/example/);
  assert.match(xml, /<w:b\/>/);
  const [reportPdf] = await Promise.all([tablet.waitForEvent('download'), tablet.getByRole('button', { name: 'تحميل PDF', exact: true }).click()]);
  assert.equal((await PDFDocument.load(readFileSync(await reportPdf.path()))).getPageCount(), 1);
  await tablet.locator('#output summary').filter({ hasText: 'تعديل القسم' }).click();
  await tablet.locator('#output textarea').fill('نص القسم بعد التعديل.');
  await tablet.locator('#output details').first().getByRole('button', { name: 'حفظ', exact: true }).click();
  await tablet.locator('.docx-preview').getByText('نص القسم بعد التعديل.', { exact: true }).waitFor();
  await tablet.locator('#language').click();
  assert.equal(await tablet.locator('html').getAttribute('dir'), 'ltr');
  await tablet.getByRole('button', { name: 'Download Word', exact: true }).waitFor();
  assert.equal(await tablet.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await tablet.reload();
  await tablet.locator('#tiles button').nth(5).click();
  await tablet.locator('#resume').click();
  await tablet.locator('.docx-preview').getByText('نص القسم بعد التعديل.', { exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);
});
