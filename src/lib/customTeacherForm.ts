// src/lib/customTeacherForm.ts -- draws a workshop type's own teacher form (written in Admin) and reads the
// answers back. Used by the hub's Teacher feedback tab and by the standalone /workshop/teacher page, which each
// pass their own class names so the questions look like the rest of that page.

import type { TeacherFormConfig } from './workshopTypeConfig';

export interface TeacherFormClasses {
  q: string; label: string; hint: string; choices: string; choice: string; choiceCheck?: string; textarea?: string;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

/** Fills `host` with the form's questions. Input names are `<prefix>-<key>` so two forms on a page never clash. */
export function renderTeacherQuestions(host: HTMLElement, form: TeacherFormConfig, prefix: string, c: TeacherFormClasses): void {
  host.replaceChildren(
    ...form.questions.map((q, i) => {
      const wrap = node('div', c.q);
      const id = `${prefix}-${q.key}`;
      const label = node('p', c.label);
      label.id = `${id}-label`;
      label.textContent = `${i + 1}. ${q.label} `;
      const hint = q.hint || (q.kind === 'multi' ? 'Select all that apply.' : '');
      if (hint) label.append(node('span', c.hint, hint));
      if (q.kind === 'text') {
        const l = node('label', c.label);
        l.htmlFor = id;
        l.append(label.textContent);
        const ta = node('textarea', c.textarea);
        ta.id = id; ta.name = id; ta.rows = 3; ta.maxLength = 1500; ta.placeholder = 'Your response...';
        wrap.append(l, ta);
        return wrap;
      }
      wrap.setAttribute('role', 'group');
      wrap.setAttribute('aria-labelledby', label.id);
      const row = node('div', c.choices);
      const options = q.kind === 'scale' ? ['1', '2', '3', '4', '5'] : q.choices;
      options.forEach((opt) => {
        const l = node('label', q.kind === 'multi' && c.choiceCheck ? c.choiceCheck : c.choice);
        const input = node('input');
        input.type = q.kind === 'multi' ? 'checkbox' : 'radio';
        input.name = id;
        input.value = opt;
        const text = q.kind === 'scale' ? (opt === '1' && q.low ? `1 · ${q.low}` : opt === '5' && q.high ? `5 · ${q.high}` : opt) : opt;
        l.append(input, node('span', undefined, text));
        row.append(l);
      });
      wrap.append(label, row);
      return wrap;
    }),
  );
}

/** Reads the answers out of `host`. A required question left blank gives { error: "Please answer question N." }. */
export function collectTeacherAnswers(host: HTMLElement, form: TeacherFormConfig, prefix: string): { answers: Record<string, string | string[] | number> } | { error: string } {
  const answers: Record<string, string | string[] | number> = {};
  for (let i = 0; i < form.questions.length; i++) {
    const q = form.questions[i];
    const name = `${prefix}-${q.key}`;
    const els = Array.from(host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`));
    if (q.kind === 'text') {
      const t = (els[0]?.value || '').trim();
      if (t) answers[q.key] = t;
    } else if (q.kind === 'multi') {
      const list = (els as HTMLInputElement[]).filter((e) => e.checked).map((e) => e.value);
      if (list.length) answers[q.key] = list;
    } else {
      const picked = (els as HTMLInputElement[]).find((e) => e.checked);
      if (picked) answers[q.key] = q.kind === 'scale' ? Number(picked.value) : picked.value;
    }
    if (q.required && answers[q.key] === undefined) return { error: `Please answer question ${i + 1}.` };
  }
  return { answers };
}
