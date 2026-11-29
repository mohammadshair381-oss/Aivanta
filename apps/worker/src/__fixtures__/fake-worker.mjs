// A stand-in worker for the supervisor test: crashes on its first start (FAKE_CRASH_MARKER),
// reports high memory when FAKE_RSS_MB is set, and stops cleanly on the IPC shutdown message.
import { existsSync, writeFileSync } from 'node:fs';

const marker = process.env.FAKE_CRASH_MARKER;
if (marker && !existsSync(marker)) {
  writeFileSync(marker, 'crashed');
  process.exit(3);
}
if (process.env.FAKE_RSS_MB) {
  setTimeout(() => process.send?.({ type: 'stats', rssMb: Number(process.env.FAKE_RSS_MB) }), 100);
}
process.on('message', (message) => {
  if (message?.type === 'shutdown') process.exit(0);
});
setInterval(() => undefined, 1_000);
