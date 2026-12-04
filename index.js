import Schema from '@deepseek-ai/schemastery';
import { createTransport } from './transport.js';

export const Config = Schema.object({
  providers: Schema.dict(Schema.boolean()).default({}).volatile(),
});
export const inject = ['llm', 'settings'];

export function apply(ctx, config) {
  const transport = createTransport(() => ({ providers: config.providers.get() }));
  ctx.effect(() => ctx.settings.configure({ auto: false }));
  ctx.effect(() => transport.install());
  ctx.on('llm/stream', (options, next) => transport.stream(options, next));
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    transport.prepare(request);
    return next();
  });
}
