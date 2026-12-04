import { describe, expect, it } from 'vitest';
import { SHARED_PACKAGE } from '@fena/shared';

// Scaffold smoke test: workspace packages resolve to their sources (no prior build needed).
describe('workspace linking', () => {
  it('imports @fena/shared from source', () => {
    expect(SHARED_PACKAGE).toBe('@fena/shared');
  });
});
