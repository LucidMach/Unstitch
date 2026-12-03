// src/lib/questionNumbers.ts -- the number shown beside each question of a workshop type's own form. A question marked
// `unnumbered` (a detail such as "Name" or "School email", or a tick box under a heading) gets none, and the numbers
// carry on without a gap. Used by the forms on the page and by the server's error messages, so they always agree.

export function questionNumbers(questions: { unnumbered?: boolean }[]): (number | null)[] {
  let n = 0;
  return questions.map((q) => (q.unnumbered ? null : ++n));
}
