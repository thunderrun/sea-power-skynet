import { registerLazyBedrockProvider } from '@earendil-works/pi-ai/lazy-bedrock-provider';
import { registerLazyOAuthFlows } from '@earendil-works/pi-ai/lazy-oauth';

// Pi normally resolves these by URL relative to its installed npm packages.
registerLazyBedrockProvider();
registerLazyOAuthFlows();
await import('../companion/host/server.ts');
