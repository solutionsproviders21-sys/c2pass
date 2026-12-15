import { describe, expect, it } from 'vitest';
import { agreement, calibrationReport, graderOf, type GradedPair } from './calibration.js';

const pair = (ai: number, human: number, extra: Partial<GradedPair> = {}): GradedPair => ({
  id: `${ai}-${human}`, kind: 'writing', task: 3, ai, human, grader: 'IA · gpt · prompts v1', at: new Date('2027-01-10'), ...extra,
});

describe('AI / examiner calibration', () => {
  it('measures bias, mean gap, agreement within 2 points and same CEFR level', () => {
    // gaps: +2, -1, +6 → bias 2.3, mean gap 3, within 2: 2/3; levels: C2/C2, B2/B2, C1/B1 → 2/3.
    expect(agreement([pair(18, 16), pair(11, 12), pair(14, 8)])).toEqual({ count: 3, bias: 2.3, meanGap: 3, within2: 0.667, sameLevel: 0.667 });
    expect(agreement([])).toMatchObject({ count: 0, bias: null });
  });

  it('groups by grader version and lists the widest gaps first', () => {
    const r = calibrationReport([pair(10, 10), pair(15, 5, { grader: 'Métriques automatiques' }), pair(12, 9, { kind: 'speaking', task: 2 })]);
    expect(r.byGrader.map((g) => [g.label, g.count])).toEqual([['IA · gpt · prompts v1', 2], ['Métriques automatiques', 1]]);
    expect(r.byExercise.map((g) => g.label)).toEqual(['Expression écrite · tâche 3', 'Expression orale · tâche 2']);
    expect(r.widestGaps[0]).toMatchObject({ ai: 15, human: 5, gap: 10 });
  });

  it('names the grader from the feedback', () => {
    expect(graderOf(null)).toBe('Métriques automatiques');
    expect(graderOf({ engine: ['metrics', 'llm'], model: 'gpt-4-turbo', promptVersion: '1' } as never)).toBe('IA · gpt-4-turbo · prompts v1');
  });
});
