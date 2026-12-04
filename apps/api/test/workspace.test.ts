import { describe, expect, it } from 'vitest';
import { formatOrderNumber } from '@fena/domain';
import { API_PREFIX } from '@fena/shared';

// Workspace packages resolve to their sources (no prior build needed).
describe('workspace linking', () => {
  it('imports @fena/shared and @fena/domain from source', () => {
    expect(API_PREFIX).toBe('/api/v1');
    expect(formatOrderNumber(42)).toBe('FO-000042');
  });
});
