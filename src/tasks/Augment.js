/**
 * Scene augmentation: told to the operator, recorded in the episode.
 *
 * DROID's real contribution is not its robot, it is its collection protocol --
 * fifty mostly-inexperienced collectors producing a usable dataset because the
 * GUI kept prompting them to vary the scene: nudge the base, move a camera,
 * change the lighting, add clutter. Diversity was manufactured deliberately
 * rather than hoped for.
 *
 * This exhibit has the same shape and a harder version of the problem: every
 * single collector is inexperienced, most will do exactly one run, and nobody
 * will read an instruction sheet. So the prompt has to be one line, appear at
 * the moment it is actionable, and cost nothing to obey.
 *
 * Two rules keep this honest:
 *
 *  1. **A condition that is not recorded is not diversity, it is noise.** Every
 *     draw goes into the episode header, so a training set can be filtered or
 *     balanced by it afterwards. Data varied in ways nobody wrote down is worse
 *     than uniform data, because you cannot tell the variation from the error.
 *  2. **Nothing here may change the answer.** These vary how the task is
 *     performed and what it looks like, never what is correct -- that is the
 *     seeded variant's job, and mixing the two makes both unanalysable.
 */

/**
 * @typedef {object} Augmentation
 * @property {string} id          stable key, recorded
 * @property {string} label       Korean prompt shown to the operator
 * @property {string} en          short English tag for the header
 * @property {'light'|'style'|'pace'|'hand'} kind
 * @property {(ctx: object) => void} [apply] optional world change
 */

/** @type {Augmentation[]} */
export const AUGMENTATIONS = [
  {
    id: 'none',
    label: '평소대로 진행하십시오',
    en: 'baseline',
    kind: 'style',
    // A third of runs are left alone on purpose. Without a baseline to compare
    // against, an augmented set cannot be shown to have helped.
    weight: 3,
  },
  {
    id: 'slow',
    label: '평소보다 **천천히**, 동작을 크게 하십시오',
    en: 'slow deliberate',
    kind: 'pace',
  },
  {
    id: 'brisk',
    label: '평소보다 **빠르게** 진행하십시오',
    en: 'brisk',
    kind: 'pace',
  },
  {
    id: 'approach_left',
    label: '작업대의 **왼쪽에 서서** 진행하십시오',
    en: 'approach from left',
    kind: 'style',
  },
  {
    id: 'approach_right',
    label: '작업대의 **오른쪽에 서서** 진행하십시오',
    en: 'approach from right',
    kind: 'style',
  },
  {
    id: 'regrasp',
    label: '물건을 한 번 **내려놓았다가 다시** 집으십시오',
    en: 'deliberate regrasp',
    kind: 'style',
    // Re-grasps are the cheapest recovery-shaped data there is: the operator
    // puts the object down and picks it up again, which is exactly the segment
    // a policy needs when its first grasp slips.
  },
  {
    id: 'dim',
    label: '조명이 어둡습니다. 그대로 진행하십시오',
    en: 'dim lighting',
    kind: 'light',
    apply: (ctx) => ctx.setExposure?.(0.62),
  },
  {
    id: 'bright',
    label: '조명이 밝습니다. 그대로 진행하십시오',
    en: 'bright lighting',
    kind: 'light',
    apply: (ctx) => ctx.setExposure?.(1.5),
  },
  {
    id: 'gloves',
    label: '**두꺼운 장갑**을 낀 상태입니다. 더 정확히 맞추십시오',
    en: 'thick gloves',
    kind: 'handicap',
    // Winter or CBRN gloves take the feel out of the fingers; here that is
    // every socket asking for a closer fit before it will seat.
    apply: (ctx) => ctx.setSnapAssist?.(0.72),
  },
  {
    id: 'urgent',
    label: '**교전 임박** — 신속하게 완료하십시오',
    en: 'time pressure',
    kind: 'pace',
    // The par the rank is judged against shortens; the work does not.
    apply: (ctx) => ctx.setParScale?.(0.75),
  },
];

/**
 * Draw one for this run.
 *
 * Uses the run's own seeded generator, so the augmentation is reproducible from
 * the episode header along with everything else the seed decides.
 *
 * @param {{int:(n:number)=>number}} run  the seeded RNG from TaskEngine
 * @param {object} ctx                    passed to `apply`
 */
export function drawAugmentation(run, ctx = {}) {
  // Weighted so the baseline appears about a third of the time.
  const pool = [];
  for (const a of AUGMENTATIONS) {
    for (let i = 0; i < (a.weight || 1); i++) pool.push(a);
  }
  const a = pool[run.int(pool.length)];
  try {
    a.apply?.(ctx);
  } catch {
    // An augmentation that cannot be applied is not worth failing a run over;
    // it simply does not happen, and the header says which one was drawn.
  }
  return a;
}
