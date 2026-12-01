import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { root } from './preact-env.ts';
const { html, render } = await import('/assets/preact.mjs');
const { Elapsed } = await import('../src/components/elapsed.ts');

const NOW = Date.parse('2026-11-04T12:00:00Z');
const realNow = Date.now;

test('Elapsed counts up when its clock ticks, in the class it is given', async () => {
  let now = NOW;
  Date.now = () => now;
  const listeners = new Set<() => void>();
  const clock = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  try {
    const since = new Date(NOW - 42_000).toISOString();
    render(html`<${Elapsed} since=${since} clock=${clock} class="ou-elapsed" />`, root);
    const span = root.querySelector('span') as HTMLElement;
    assert.equal(span.className, 'ou-elapsed');
    assert.equal(span.getAttribute('data-since'), since);
    assert.equal(span.textContent, '0:42');
    await waitFor(() => listeners.size > 0, { label: 'Elapsed to subscribe' }); // Preact runs effects after the paint
    now += 3_000;
    listeners.forEach((listener) => listener());
    await waitFor(() => root.querySelector('span')?.textContent === '0:45', {
      label: 'the new time',
    });
    render(html`<${Elapsed} since=${since} clock=${clock} />`, root);
    assert.equal(root.querySelector('span')?.className, 'ou-ui-elapsed');
    render(null, root);
    await waitFor(() => listeners.size === 0, { label: 'Elapsed to stop listening' });
  } finally {
    Date.now = realNow;
  }
});
