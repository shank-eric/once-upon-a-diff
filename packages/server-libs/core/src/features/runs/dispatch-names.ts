import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';
import { createHash } from 'node:crypto';
import type { Shape } from './briefs.ts';
import { flat } from './checkout.ts';
import { text, type DispatchInput } from './dispatch-input.ts';

/** An author's plan and build are shapes of the author role; every other role is its own shape. */
export function shapeOf(input: DispatchInput): Shape {
  if (input.role !== 'author') {
    return input.role;
  }
  if (input.plan) {
    return 'plan';
  }
  return input.fromNotes ? 'build' : 'author';
}

const HASH_LEN = 5;

/** `name` as is when it fits RUN_NAME_MAX; else cut, ending in a short hash of the whole name so two long names never meet (a kept `tail` stays last when it fits). */
export function fitRunName(name: string, tail = ''): string {
  if (name.length <= RUN_NAME_MAX) {
    return name;
  }
  const hash = createHash('sha1').update(name).digest('hex').slice(0, HASH_LEN);
  const keepTail = name.endsWith(tail) && tail.length + HASH_LEN + 2 <= RUN_NAME_MAX ? tail : '';
  const body = name.slice(0, name.length - keepTail.length);
  const room = RUN_NAME_MAX - keepTail.length - HASH_LEN - 1;
  return `${body.slice(0, room).replace(/-+$/, '')}-${hash}${keepTail}`;
}

/** A run name from its prefix, branch and suffix, fitted to RUN_NAME_MAX. */
export function runNameOf(prefix: string, branch: string, suffix = ''): string {
  return fitRunName(`${prefix}${flat(branch)}${suffix}`, suffix);
}

/** The run's name: the branch's, with the prefix and suffix its shape gives it; a given --name is fitted too. */
export function nameOf(input: DispatchInput, shape: Shape, branch: string): string {
  const given = text(input.name);
  if (given) {
    return fitRunName(given);
  }
  const parts: Record<Shape, { prefix: string; suffix: string }> = {
    author: { prefix: '', suffix: '' },
    plan: { prefix: '', suffix: '' },
    build: { prefix: '', suffix: '-build' },
    fixer: { prefix: 'fix-', suffix: '' },
    critic: { prefix: 'review-', suffix: '' },
    storyteller: { prefix: 'story-', suffix: '' },
    helper: { prefix: 'check-', suffix: '' },
    research: { prefix: 'research-', suffix: '' },
    writer: { prefix: 'fw-', suffix: `-${text(input.key) ?? 'x'}` },
    finisher: { prefix: 'finish-', suffix: '' },
  };
  return runNameOf(parts[shape].prefix, branch, parts[shape].suffix);
}
