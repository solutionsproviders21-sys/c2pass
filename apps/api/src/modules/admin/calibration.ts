import { Controller, Get, Inject, Query } from '@nestjs/common';
import { cefrFromTwenty } from '@c2pass/shared';
import { z } from 'zod';
import { Roles } from '../../common/auth.js';
import { ContentRepository } from '../content/content.repository.js';
import type { WritingFeedback } from '../content/content.types.js';

/** One copy graded by both the AI and a human examiner. */
export interface GradedPair {
  id: string;
  kind: 'writing' | 'speaking';
  task: number;
  ai: number;
  human: number;
  /** Which grader produced the AI mark: "IA · <model> · prompts v<n>", or the metrics alone. */
  grader: string;
  at: Date;
}

export interface Agreement {
  count: number;
  /** Mean of (AI − human): above 0, the AI is too generous. */
  bias: number | null;
  /** Mean absolute gap, in points out of 20. */
  meanGap: number | null;
  /** Share of copies where the two marks are at most 2 points apart. */
  within2: number | null;
  /** Share of copies placed at the same CEFR level by both. */
  sameLevel: number | null;
}

/** Below this many double-graded copies, a figure says little: the page shows it as indicative. */
export const MIN_RELIABLE = 30;

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export function agreement(pairs: GradedPair[]): Agreement {
  const n = pairs.length;
  if (!n) return { count: 0, bias: null, meanGap: null, within2: null, sameLevel: null };
  const sum = (f: (p: GradedPair) => number) => pairs.reduce((s, p) => s + f(p), 0);
  return {
    count: n,
    bias: round(sum((p) => p.ai - p.human) / n),
    meanGap: round(sum((p) => Math.abs(p.ai - p.human)) / n),
    within2: round(sum((p) => (Math.abs(p.ai - p.human) <= 2 ? 1 : 0)) / n, 3),
    sameLevel: round(sum((p) => (cefrFromTwenty(p.ai) === cefrFromTwenty(p.human) ? 1 : 0)) / n, 3),
  };
}

export function graderOf(feedback: WritingFeedback | null): string {
  if (!feedback?.engine?.includes('llm')) return 'Métriques automatiques';
  return `IA · ${feedback.model ?? 'modèle inconnu'} · prompts v${feedback.promptVersion ?? '?'}`;
}

/** Report of the calibration page: overall, per grader version, per exercise, per month, and the widest gaps. */
export function calibrationReport(pairs: GradedPair[]) {
  const groupBy = (key: (p: GradedPair) => string) => {
    const groups = new Map<string, GradedPair[]>();
    for (const p of pairs) groups.set(key(p), [...(groups.get(key(p)) ?? []), p]);
    return [...groups].map(([label, list]) => ({ label, ...agreement(list) }));
  };
  const label = (p: GradedPair) => `${p.kind === 'writing' ? 'Expression écrite' : 'Expression orale'} · tâche ${p.task}`;
  return {
    minReliable: MIN_RELIABLE,
    overall: agreement(pairs),
    byGrader: groupBy((p) => p.grader).sort((a, b) => b.count - a.count),
    byExercise: groupBy(label).sort((a, b) => a.label.localeCompare(b.label)),
    byMonth: groupBy((p) => p.at.toISOString().slice(0, 7)).sort((a, b) => a.label.localeCompare(b.label)),
    widestGaps: [...pairs]
      .sort((a, b) => Math.abs(b.ai - b.human) - Math.abs(a.ai - a.human))
      .slice(0, 15)
      .map((p) => ({ id: p.id, exercise: label(p), grader: p.grader, ai: p.ai, human: p.human, gap: round(p.ai - p.human), at: p.at })),
  };
}

/**
 * Continuous validation of the AI examiner (cahier des charges p. 25, risk « fiabilité de la correction IA »):
 * every copy a certified examiner grades (Premium Pro option) is compared with the AI's mark on the same copy.
 */
@Controller('admin/calibration')
@Roles('admin')
export class CalibrationController {
  constructor(@Inject(ContentRepository) private readonly content: ContentRepository) {}

  @Get()
  async report(@Query('days') days?: string) {
    const d = z.coerce.number().int().min(1).max(3650).optional().parse(days || undefined);
    const since = d ? { 'humanReview.at': { $gte: new Date(Date.now() - d * 86_400_000) } } : {};
    const filter = { aiScore: { $ne: null }, 'humanReview.score': { $exists: true }, ...since };
    const projection = { _id: 1, task: 1, aiScore: 1, feedback: 1, humanReview: 1 } as const;
    const [writings, audios] = await Promise.all([
      this.content.writings.find(filter, { projection }).toArray(),
      this.content.audios.find(filter, { projection }).toArray(),
    ]);
    const pairs: GradedPair[] = [
      ...writings.map((w) => ({ ...w, kind: 'writing' as const })),
      ...audios.map((a) => ({ ...a, kind: 'speaking' as const })),
    ].map((s) => ({
      id: s._id, kind: s.kind, task: s.task, ai: s.aiScore!, human: s.humanReview!.score,
      grader: graderOf(s.feedback), at: new Date(s.humanReview!.at),
    }));
    return calibrationReport(pairs);
  }
}
