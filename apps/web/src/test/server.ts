import { setupServer } from 'msw/node';
import { handlers } from '../mocks/handlers';

/** MSW in Node for component tests: the same contract-checked handlers as development. */
export const server = setupServer(...handlers);
