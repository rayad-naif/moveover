/**
 * Automations. Source systems describe steps differently, and most do not share them at all, so everything goes
 * through one simple recipe: a list of steps, which is also what people can type by hand.
 * Only step types confirmed in the CRM's own API documentation are generated. The rest become a to-do list.
 */
const UNITS = { minute: 'minutes', minutes: 'minutes', hour: 'hours', hours: 'hours', day: 'days', days: 'days', week: 'weeks', weeks: 'weeks' };

export function parseRecipe(source) {
  return String(source).split('\n').map((l) => l.replace(/^\s*(\d+[.)]|[-*])\s*/, '').trim()).filter(Boolean).slice(0, 60).map((line) => {
    let m;
    if ((m = line.match(/^wait\s+(?:for\s+)?(\d+)\s*(minutes?|hours?|days?|weeks?)$/i))) return { type: 'wait', value: Number(m[1]), unit: UNITS[m[2].toLowerCase()] };
    if ((m = line.match(/^(?:send\s+)?(?:sms|text)\s*[:-]\s*(.+)$/i))) return { type: 'sms', text: m[1] };
    if ((m = line.match(/^(?:add\s+)?tags?\s*[:-]\s*(.+)$/i))) return { type: 'tag', tags: m[1].split(',').map((t) => t.trim()).filter(Boolean) };
    if ((m = line.match(/^webhook\s*[:-]?\s*(https:\/\/\S+)$/i))) return { type: 'webhook', url: m[1] };
    return { type: 'manual', text: line };
  });
}
export const recipeText = (steps) => steps.map((s) => ({ wait: `Wait ${s.value} ${s.unit}`, sms: `SMS: ${s.text}`, tag: `Tag: ${(s.tags || []).join(', ')}`, webhook: `Webhook: ${s.url}` })[s.type] || s.text).join('\n');

export function toWorkflow(name, steps) {
  const actions = [], todo = [];
  steps.forEach((s, i) => {
    const id = `step-${i + 1}`;
    if (s.type === 'wait') { const weeks = s.unit === 'weeks'; actions.push({ id, type: 'wait', name: `Wait ${s.value} ${s.unit}`, attributes: { type: 'time', startAfter: { when: 'after', type: weeks ? 'days' : s.unit, value: weeks ? s.value * 7 : s.value } } }); }
    else if (s.type === 'sms') actions.push({ id, type: 'sms', name: 'Send SMS', attributes: { body: s.text } });
    else if (s.type === 'tag') actions.push({ id, type: 'add_contact_tag', name: 'Add tag', attributes: { tags: s.tags } });
    else if (s.type === 'webhook') actions.push({ id, type: 'webhook', name: 'Webhook', attributes: { method: 'POST', url: s.url, headers: [], customData: [{ key: 'email', value: '{{contact.email}}' }] } });
    else todo.push(`${actions.length ? `After "${actions.at(-1).name}"` : 'At the start'}: ${s.text}`);
  });
  return { todo, definition: { version: 1, name, source: { system: 'api' }, triggers: [{ type: 'contact_created', name: 'New contact (check this)' }], actions, edges: actions.slice(1).map((a, i) => ({ from: actions[i].id, to: a.id })) } };
}
