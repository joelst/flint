import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import NonGenerativeTryIt from './NonGenerativeTryIt.svelte';

describe('NonGenerativeTryIt cached variant selection', () => {
  const cachedVariantIds = ['model-cpu:1', 'model-cuda:2'];

  it('passes the selected variant to ranking', async () => {
    const onRank = vi.fn(async () => ({} as never));
    const onDecide = vi.fn(async () => ({} as never));
    render(NonGenerativeTryIt, {
      kind: 'rank',
      modelAlias: 'model',
      cachedVariantIds,
      onRank,
      onDecide,
    });

    await fireEvent.change(screen.getByRole('combobox', { name: 'Cached variant' }), {
      target: { value: 'model-cuda:2' },
    });
    await fireEvent.input(screen.getByLabelText('Candidates, one per line'), {
      target: { value: 'alpha\nbeta' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Rank' }));

    expect(onRank).toHaveBeenCalledWith('model', 'model-cuda:2', { answers: ['alpha', 'beta'] });
  });

  it('passes the selected variant to decision', async () => {
    const onRank = vi.fn(async () => ({} as never));
    const onDecide = vi.fn(async () => ({} as never));
    render(NonGenerativeTryIt, {
      kind: 'decision',
      modelAlias: 'model',
      cachedVariantIds,
      onRank,
      onDecide,
    });

    await fireEvent.change(screen.getByRole('combobox', { name: 'Cached variant' }), {
      target: { value: 'model-cuda:2' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Decide' }));

    expect(onDecide).toHaveBeenCalledWith(
      'model',
      'model-cuda:2',
      expect.objectContaining({ questions: expect.any(Object) }),
    );
  });
});
