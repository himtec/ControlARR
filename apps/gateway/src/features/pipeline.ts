// Feature module: Pipeline view and the Advisor's usage history, weekly digest and optional AI ideas.
import { z } from 'zod';
import { registerFeature, registerJob, type FeatureDeps } from './registry';
import { PipelineService } from '../services/pipeline/collect';
import { DigestService } from '../digest';
import { AI_SECRET, aiSettings, buildAiPayload, runAi, updateAiSettings } from '../ai';
import { evaluate } from '../advisor';

const HOUR = 3_600_000;

/** One DigestService per app instance (routes and the job share it). */
const digests = new WeakMap<FeatureDeps['app'], DigestService>();
const digestFor = (d: FeatureDeps) => {
  let s = digests.get(d.app);
  if (!s) digests.set(d.app, (s = new DigestService(d.store, d.advisor)));
  return s;
};

registerFeature((d) => {
  const { app, store, advisor } = d;
  const pipeline = new PipelineService(store, d.up, d.monitor, d.overview);

  // ---------------- Pipeline view
  app.get('/api/pipeline', async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query ?? {});
    return pipeline.get(limit);
  });

  // ---------------- Advisor v2: usage history
  app.get('/api/advisor/history', async () => advisor.history());

  // ---------------- Advisor v2: weekly digest
  app.get('/api/advisor/digest', async () => digestFor(d).view());

  app.put('/api/advisor/digest', async (req) => {
    const patch = z
      .object({ enabled: z.boolean().optional(), weekday: z.number().int().min(0).max(6).optional(), hour: z.number().int().min(0).max(23).optional() })
      .strict()
      .parse(req.body ?? {});
    digestFor(d).update(patch);
    return digestFor(d).view();
  });

  app.post('/api/advisor/digest/send', async () => {
    await digestFor(d).sendNow();
    return { ok: true };
  });

  // ---------------- Advisor v2: optional AI mode
  app.get('/api/advisor/ai', async () => aiSettings(store));

  app.put('/api/advisor/ai', async (req) => {
    const patch = z
      .object({
        enabled: z.boolean().optional(),
        model: z
          .string()
          .max(80)
          .regex(/^[a-z0-9][a-z0-9.@:_-]*$/i, 'Use a Claude model id such as claude-sonnet-5-5')
          .optional(),
        apiKey: z.string().max(300).nullable().optional(),
      })
      .strict()
      .parse(req.body ?? {});
    return updateAiSettings(store, patch);
  });

  const payload = async () => {
    const ctx = await advisor.context();
    return buildAiPayload(ctx, evaluate(ctx, store.suggestionStatuses()));
  };

  /** Exactly what "Send to Claude" would send (nothing leaves the LAN here). */
  app.post('/api/advisor/ai/preview', async () => payload());

  app.post('/api/advisor/ai/run', async () => {
    const s = aiSettings(store);
    if (!s.enabled) throw Object.assign(new Error('AI mode is off. Turn it on in the AI ideas card first.'), { statusCode: 400 });
    const apiKey = store.getSecret(AI_SECRET);
    if (!apiKey) throw Object.assign(new Error('Add your Claude API key first.'), { statusCode: 400 });
    return runAi(await payload(), { apiKey, model: s.model });
  });
});

// ---------------- jobs

/** Daily usage snapshot: once shortly after start (if none today), then checked hourly. */
registerJob((d) => {
  const run = () =>
    d.advisor.snapshot().catch((err: Error) => d.app.log.warn({ err: err.message }, 'advisor usage snapshot failed'));
  const first = setTimeout(run, 20_000);
  const every = setInterval(run, HOUR);
  first.unref?.();
  every.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
});

/** Weekly digest: checks every 15 minutes, sends at most once per scheduled day. */
registerJob((d) => {
  const run = () =>
    digestFor(d)
      .tick()
      .catch((err: Error) => d.app.log.warn({ err: err.message }, 'weekly digest failed'));
  const first = setTimeout(run, 60_000);
  const every = setInterval(run, 15 * 60_000);
  first.unref?.();
  every.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
});
