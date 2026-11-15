import Schema from '@deepseek-ai/schemastery';
import { createTransport } from './transport.js';

export const SETTINGS_NAMESPACE = 'azure-history-compat';
export const Config = Schema.object({
  providers: Schema.dict(Schema.boolean()).default({}).volatile(),
});
export const inject = ['llm', 'settings'];

export function apply(ctx, config) {
  const ns = ctx.fiber.entry?.options.id ?? SETTINGS_NAMESPACE;
  const readConfig = () => ({ providers: config.providers.get() });
  const transport = createTransport(readConfig);
  ctx.effect(() => ctx.settings.configure({ auto: false }));
  ctx.effect(() => transport.install());
  ctx.on('llm/stream', (options, next) => transport.stream(options, next));
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    transport.prepare(request);
    return next();
  });

  // UI and agent use the same existing settings.mutate operation: the config
  // editor owns persistence, validation, conflict fencing and volatile updates.
  ctx.inject(['tools'], child => {
    child.effect(() => child.tools.register({
      name: 'azure_history_compat',
      description: 'Read or set Azure cross-resource history compatibility for one provider’s Responses requests. Disabled by default; changes affect every session in this profile. Does not grant Azure access permissions.',
      parameters: {
        type: 'object',
        properties: {
          provider: { type: 'string', minLength: 1, description: 'Exact pi-ai provider route ID. Omit to list active providers.' },
          enabled: { type: 'boolean', description: 'Set compatibility for this provider; omit to read. Requires provider.' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args) {
        const { provider, enabled } = args;
        if (enabled !== undefined && (typeof provider !== 'string' || typeof enabled !== 'boolean')) {
          throw new Error('provider and boolean enabled are required to write.');
        }
        const directory = ctx.llm.listConfigurableProviders().filter(row => row.settingsNs === 'llm-pi-ai');
        if (provider !== undefined && !directory.some(row => row.provider === provider)) {
          throw new Error('Unknown pi-ai provider route.');
        }
        if (enabled !== undefined) {
          const current = ctx.settings.describe({ redactSecrets: true }).find(row => row.ns === ns);
          if (!current) throw new Error('Azure history compatibility settings are unavailable.');
          await ctx.settings.mutate(ns, [{ op: 'set', path: ['providers', provider], value: enabled }], current.revision);
        }
        const { providers } = readConfig();
        const live = new Set(ctx.llm.listProviders().map(row => row.id));
        return {
          mode: 'opt-in; next request',
          transport: 'pi-ai HTTP Responses (/responses); other protocols are unchanged',
          providers: directory.filter(row => provider !== undefined ? row.provider === provider : live.has(row.provider))
            .map(row => ({ provider: row.provider, enabled: providers[row.provider] === true })),
        };
      },
    }));
  });
}
