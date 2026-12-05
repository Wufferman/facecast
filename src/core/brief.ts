/**
 * The Guide: what the user wants made, written for an agent. The same checks show in the
 * Guide as a checklist and reach the agent with the brief, so both see what is missing.
 */
import type { Brief, Doc } from '../types';

export const FORMATS = ['16:9', '9:16', '1:1', '4:5'] as const;

export const emptyBrief = (): Brief => ({ story: '', duration: 0, formats: [], style: '', files: [], questions: [] });

/** What the brief still lacks for an agent to build without guessing (empty = ready). */
export function briefGaps(brief: Brief | undefined, doc: Pick<Doc, 'objects'>): string[] {
  const b = brief ?? emptyBrief();
  const gaps: string[] = [];
  const story = b.story.trim();
  if (!story) gaps.push('Describe what to make: the story or what the film should show.');
  else if (story.split(/\s+/).length < 12) gaps.push('Say a little more in the story: who it is for and what they should take away.');
  if (!b.duration) gaps.push('Set the length.');
  if (!b.formats.length) gaps.push('Pick at least one format (16:9, 9:16…).');
  if (!b.files.some((f) => f.kind === 'model') && !doc.objects.length) gaps.push('Add the 3D model(s).');
  for (const f of b.files) if (!f.note.trim()) gaps.push(`Say what "${f.name}" is${f.kind === 'image' ? ' and what to take from it (look, layout, colours…)' : ''}.`);
  const open = b.questions.filter((q) => !q.answer?.trim()).length;
  if (open) gaps.push(`Answer the agent's ${open === 1 ? 'question' : `${open} questions`}.`);
  return gaps;
}
