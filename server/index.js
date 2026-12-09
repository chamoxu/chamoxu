import { createApp } from './app.js';

const { server, ctx, close } = await createApp();
server.listen(ctx.cfg.port, () => {
  console.log(`[server] http://localhost:${ctx.cfg.port}  (paiement : ${ctx.cfg.payment.provider}, env : ${ctx.cfg.env})`);
  if (!ctx.storage.hasImageProcessing) console.warn('[storage] sharp indisponible : pas d’aperçus automatiques.');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => close().then(() => process.exit(0)));
