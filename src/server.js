import { app } from './app.js';
import { config } from './config.js';
import { runDue } from './cron.js';
app.listen(config.port, () => console.log(`${config.appName} on http://localhost:${config.port}${config.demo ? ' (demo)' : ''}`));
let busy = false;
setInterval(async () => { if (busy) return; busy = true; try { await runDue(); } catch (e) { console.error('background run failed', e.message); } finally { busy = false; } }, config.demo ? 3000 : 20000);
