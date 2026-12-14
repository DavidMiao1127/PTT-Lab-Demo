import { basePairs, type Pair } from './demo-corpus';

export const granularities = ['passage', 'paragraph', 'sentence'] as const;
export const exposureLevels = ['general', 'basic', 'full'] as const;
export const baselines = [
  { id: 'B1', label: 'No persona', accuracyOffset: .10 },
  { id: 'B2', label: 'Name-only prompting', accuracyOffset: .05 },
  { id: 'B3', label: 'Multi-tier persona', accuracyOffset: 0 },
  { id: 'B4', label: 'Biographical profile', accuracyOffset: .02 },
  { id: 'B5', label: 'Few-shot prompting', accuracyOffset: -.04 },
  { id: 'B6', label: 'Personalized RAG', accuracyOffset: -.07 },
  { id: 'B8', label: 'User-specific LoRA', accuracyOffset: -.065 },
  { id: 'B9', label: 'User embedding', accuracyOffset: -.05 },
] as const;
export const backbones = [
  { id: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash' },
  { id: 'qwen3.8-flash', label: 'Qwen3.8-Flash' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
] as const;

export type Level = typeof granularities[number];
export type Exposure = typeof exposureLevels[number];
type Baseline = typeof baselines[number]['id'];
type Backbone = typeof backbones[number]['id'];
type Side = 'A' | 'B';
type Answer = {
  text_id: string; pair_id: string; example_pair_id: string; real: Side; choice: Side;
  correct: boolean; confidence: number; active_ms: number; baseline: Baseline; backbone: Backbone; level: Level;
};
type Trial = { pair: Pair; answer: Answer };
type TrialDraft = { pair: Pair; answer: Omit<Answer, 'backbone'> };
type Point = { type: 'move' | 'click'; t: number; x: number; y: number; w: number; h: number };

function seededRandom(seed: number) {
  return () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(values: readonly T[], random: () => number) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const studyDomains = [
  { id: 'law', label: { zh: '法学', en: 'Law' }, texts: { sentence: 400, paragraph: 273, passage: 263 },
    participants: { general: 8, basic: 4, full: 4 }, sentenceAccuracy: { general: .675, basic: .70, full: .805 },
    examples: ['顾承远', '沈怀川'] },
  { id: 'economics', label: { zh: '金融', en: 'Finance' }, texts: { sentence: 300, paragraph: 183, passage: 225 },
    participants: { general: 6, basic: 3, full: 3 }, sentenceAccuracy: { general: .675, basic: .705, full: .715 },
    examples: ['周闻达'] },
  { id: 'literature', label: { zh: '文学', en: 'Literature' }, texts: { sentence: 200, paragraph: 172, passage: 0 },
    participants: { general: 4, basic: 2, full: 2 }, sentenceAccuracy: { general: .695, basic: .70, full: .725 },
    examples: ['苏蘅', '叶怀青'] },
] as const;
const accuracyByExposure = { general: .71, basic: .83, full: .92 };
const accuracyByLevel = { passage: .11, paragraph: 0 };
const readingTime = { passage: 61_000, paragraph: 40_000, sentence: 24_000 };
const pageSize = 25;

function createTrial(pair: Pair, textId: string, level: Level, method: typeof baselines[number], accuracy: number, random: () => number): TrialDraft {
  const correct = random() < accuracy;
  const real: Side = random() < .5 ? 'A' : 'B';
  const choice = correct ? real : real === 'A' ? 'B' : 'A';
  const confidence = Math.max(1, Math.min(5, Math.round(
    3.35 + (correct ? .65 : -.15) + (accuracy - .6) + (random() - .5) * 2.6,
  )));
  const active_ms = Math.round(readingTime[level] * (.55 + random()));
  return { pair, answer: {
    text_id: textId, pair_id: textId + '-' + method.id, example_pair_id: pair.id,
    real, choice, correct, confidence, active_ms, baseline: method.id, level,
  } };
}

function createRound(domain: typeof studyDomains[number], role: Exposure, index: number, trials: Trial[]) {
  const answers = trials.map(trial => trial.answer);
  const elapsed = answers.reduce((sum, answer) => sum + answer.active_ms, 0);
  const created_at = Date.UTC(2026, 10, 16, 12) - index * 14 * 60_000;
  const session = {
    id: 'round-' + String(index + 1).padStart(3, '0'),
    profile: { domain: domain.id, role, professional: role !== 'general' }, status: 'complete' as const,
    items: trials.map(({ pair, answer }) => ({ id: answer.pair_id, flip: pair.real !== answer.real })),
    created_at, completed_at: created_at + elapsed,
  };
  return { session, trials, answers };
}

function simulateDomain(domain: typeof studyDomains[number], domainIndex: number) {
  const random = seededRandom(5901 + domainIndex * 239);
  const participants = exposureLevels.flatMap(role => Array.from({ length: domain.participants[role] }, () => ({
    role, skill: (random() - .5) * .06, trials: [] as TrialDraft[],
  })));
  const assignmentOrder = shuffle(participants, random);
  const methodUsage = baselines.map(method => ({ method, count: 0 }));
  const examples: readonly string[] = domain.examples;
  let sourcesSoFar = 0;
  let judgmentsSoFar = 0;

  for (const level of granularities) {
    const textCount = domain.texts[level];
    if (textCount === 0) continue;
    const pairs = basePairs.filter(pair => pair.domain === domain.id && pair.level === level && examples.includes(pair.author));
    sourcesSoFar += textCount;
    // Round cumulatively and rotate participants across granularities to balance whole-question quotas.
    const target = Math.round(sourcesSoFar * participants.length / 4);
    const judgmentCount = target - judgmentsSoFar;
    const textOrder = shuffle(Array.from({ length: textCount }, (_, index) => index), random);
    for (const [position, index] of textOrder.entries()) {
      const start = Math.floor(position * judgmentCount / textCount);
      const end = Math.floor((position + 1) * judgmentCount / textCount);
      const textId = domain.id + '-' + level + '-' + String(index + 1).padStart(4, '0');
      const pair = pairs[index % pairs.length];
      // Draw distinct methods for anyone assigned the same source, favoring methods with fewer judgments.
      const methods = shuffle(methodUsage, random).sort((a, b) => a.count - b.count);
      for (let slot = start; slot < end; slot++) {
        const { role, skill, trials } = assignmentOrder[(judgmentsSoFar + slot) % participants.length];
        const usage = methods[slot - start];
        const { method } = usage;
        const exposureAccuracy = level === 'sentence'
          ? domain.sentenceAccuracy[role]
          : accuracyByExposure[role] + accuracyByLevel[level];
        const accuracy = Math.min(.98, exposureAccuracy + method.accuracyOffset + skill);
        trials.push(createTrial(pair, textId, level, method, accuracy, random));
        usage.count++;
      }
    }
    judgmentsSoFar = target;
  }

  const backboneUsage = Object.fromEntries(baselines.map(({ id }) => [id,
    Object.fromEntries(backbones.map(({ id }) => [id, 0])),
  ]));
  return participants.map(({ role, trials }) => {
    // One trial per backbone in each block keeps every annotator's mix balanced.
    // Group trials by baseline and favor the least-used backbone when a block spans methods.
    trials.sort((a, b) => a.answer.baseline.localeCompare(b.answer.baseline));
    const assigned: Trial[] = [];
    for (let index = 0; index < trials.length; index += backbones.length) {
      const available = shuffle(backbones, random);
      for (const { pair, answer } of trials.slice(index, index + backbones.length)) {
        const usage = backboneUsage[answer.baseline];
        available.sort((a, b) => usage[a.id] - usage[b.id]);
        const backbone = available.shift()!.id;
        usage[backbone]++;
        assigned.push({ pair, answer: { ...answer, backbone, pair_id: answer.pair_id + '-' + backbone } });
      }
    }
    return { domain, role, trials: shuffle(assigned, random) };
  });
}

const rounds = studyDomains.flatMap(simulateDomain)
  .map(({ domain, role, trials }, index) => createRound(domain, role, index, trials));
const roundsById = new Map(rounds.map(round => [round.session.id, round]));
const observations = rounds.flatMap(({ session, answers }) => answers.map(answer => ({ ...answer, role: session.profile.role })));

function summarize(answers: readonly Answer[]) {
  const count = answers.length;
  return {
    count,
    accuracy: count ? answers.filter(answer => answer.correct).length / count : 0,
    confidence: count ? answers.reduce((sum, answer) => sum + answer.confidence, 0) / count : 0,
  };
}

export const adminStatistics = {
  rounds: rounds.length,
  overall: summarize(observations),
  domains: studyDomains.map(({ id, label, texts }) => {
    const participants = rounds.filter(round => round.session.profile.domain === id);
    return {
      id, label, texts, sources: granularities.reduce((sum, level) => sum + texts[level], 0),
      general: participants.filter(round => !round.session.profile.professional).length,
      professional: participants.filter(round => round.session.profile.professional).length,
      ...summarize(participants.flatMap(round => round.answers)),
    };
  }),
  granularity: granularities.map(id => ({ id, ...summarize(observations.filter(answer => answer.level === id)) })),
  exposure: exposureLevels.map(id => ({
    id, participants: rounds.filter(round => round.session.profile.role === id).length,
    ...summarize(observations.filter(answer => answer.role === id)),
  })),
  baseline: baselines.map(({ id, label }) => ({ id, label, ...summarize(observations.filter(answer => answer.baseline === id)) })),
  backbone: backbones.map(({ id, label }) => ({ id, label, ...summarize(observations.filter(answer => answer.backbone === id)) })),
};

export function getAdminData(page = 0) {
  const records = rounds.slice(page * pageSize, (page + 1) * pageSize).map(({ session, answers }) => ({
    ...session, answers, statistics: summarize(answers),
  }));
  return { total: rounds.length, page, pageSize, records, simulated: true };
}

function evidenceText(pair: Pair, answer: Answer) {
  const flip = answer.real !== pair.real;
  const candidate = (answer.choice === 'A') !== flip ? pair.a : pair.b;
  const text = candidate.slice(0, 210).trimEnd();
  const start = pair.context_before.length;
  return { side: answer.choice, scope: 'full' as const, text, start, end: start + text.length };
}

export function getAdminDetail(id: string, selectedPair?: string) {
  const round = roundsById.get(id);
  if (!round) throw new Error('Unknown simulated annotation record.');
  let time = round.session.created_at;
  const visits = round.trials.map(({ answer }) => {
    const visit = { pair_id: answer.pair_id, opened_at: time };
    time += answer.active_ms;
    return visit;
  });

  const evidence = round.trials.slice(0, Math.ceil(round.trials.length * .1)).map(({ pair, answer }, index) => ({
    id: id + '-evidence-' + index, pair_id: answer.pair_id,
    payload: {
      factors: ['语言风格：句法与段落节奏'],
      reason: 'The selected span and its connection to the surrounding text informed this simulated judgment.',
      quotes: [evidenceText(pair, answer)],
    },
  }));
  const events = round.trials.flatMap(({ pair, answer }, index) => {
    if (selectedPair && answer.pair_id !== selectedPair) return [];
    const start = visits[index].opened_at + 1200;
    const w = 1280, h = 800;
    const coordinates = [[210, 135], [315, 192], [440, 265], [500, 310], [540, 312], [553, 350], [589, 400], [720, 520], [860, 630]];
    // Draw the same sequence for a given pair whether viewing or exporting the round.
    const jitter = seededRandom(Number(id.slice(-3)) * 601 + index * 3209);
    const points: Point[] = coordinates.map(([x, y], i) => ({
      type: i === coordinates.length - 1 ? 'click' : 'move', t: start + i * 850,
      x: x + Math.round(jitter() * 34), y: y + Math.round(jitter() * 30), w, h,
    }));
    const dwell = {
      type: 'selection_dwell' as const, w, h, t: start + 5600,
      dwell: {
        id: id + '-dwell-' + index, stage: 'judgment', startedAt: start + 1900, durationMs: 3700,
        ...evidenceText(pair, answer), rects: [{ x: 420, y: 263, width: 260, height: 42 }],
      },
    };
    return [{ pair_id: answer.pair_id, payload: [...points, dwell] }];
  });

  return { session: round.session, answers: round.answers, evidence, visits, events, eventTotal: events.length, simulated: true };
}
