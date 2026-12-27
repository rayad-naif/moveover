import { UserError } from '../http.js';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * Course outline as plain text:
 *   # Module
 *   ## Lesson | https://video-link
 *   any other line is lesson text
 */
export function parseOutline(text) {
  const modules = []; let lesson;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim(); if (!line) { if (lesson?.body.length) lesson.body.push(''); continue; }
    if (/^##\s+/.test(line)) {
      if (!modules.length) modules.push({ title: 'Lessons', lessons: [] });
      const [title, link] = line.slice(2).split('|').map((s) => s.trim());
      if (link && !/^https:\/\/\S+$/.test(link)) throw new UserError(`"${title}": the video link must start with https://`);
      modules.at(-1).lessons.push((lesson = { title, link: link || null, body: [] }));
    } else if (/^#\s+/.test(line)) { modules.push({ title: line.slice(1).trim(), lessons: [] }); lesson = null; } else if (lesson) lesson.body.push(line);
    else throw new UserError(`Start with a module ("# Name") or a lesson ("## Name"). Found: ${line.slice(0, 60)}`);
  }
  if (!modules.some((m) => m.lessons.length)) throw new UserError('Add at least one lesson, for example: ## Welcome | https://youtu.be/...');
  return modules;
}
function embed(link) {
  const u = new URL(link); const host = u.hostname.replace(/^www\./, ''); let src;
  if (host === 'youtu.be') src = `https://www.youtube.com/embed/${encodeURIComponent(u.pathname.slice(1))}`;
  else if (host === 'youtube.com' && u.searchParams.get('v')) src = `https://www.youtube.com/embed/${encodeURIComponent(u.searchParams.get('v'))}`;
  else if (host === 'vimeo.com' && /^\/\d+/.test(u.pathname)) src = `https://player.vimeo.com/video/${u.pathname.match(/\d+/)[0]}`;
  else if (host === 'loom.com' && u.pathname.startsWith('/share/')) src = `https://www.loom.com/embed/${encodeURIComponent(u.pathname.split('/')[2])}`;
  return src ? `<p><iframe src="${src}" width="100%" height="420" frameborder="0" allowfullscreen></iframe></p>` : '';
}
export const lessonHtml = (l) => (l.link ? `${embed(l.link)}<p><a href="${esc(l.link)}">Watch the video</a></p>` : '') + l.body.join('\n').split(/\n{2,}/).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');

/** Creates everything as a draft, so members see nothing until it has been checked. Resumes from `state` after a failure. */
export async function buildCourse(ghl, title, modules, state, save, deadline) {
  if (!state.product) { state.product = (await ghl.createCourse({ title, description: '' })).id; await save(); }
  for (const [i, m] of modules.entries()) {
    if (!state.cats[i]) { state.cats[i] = (await ghl.createCategory(state.product, { title: m.title, visibility: 'draft', sequenceNo: i + 1 })).id; await save(); }
    for (const [j, l] of m.lessons.entries()) {
      const k = `${i}-${j}`; if (state.lessons[k]) continue;
      if (Date.now() > deadline) return false;
      state.lessons[k] = (await ghl.createLesson(state.product, { title: l.title, description: lessonHtml(l), categoryId: state.cats[i], visibility: 'draft', sequenceNo: j + 1 })).id; await save();
    }
  }
  return true;
}
