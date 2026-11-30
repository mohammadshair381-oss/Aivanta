// Imported first by main.tsx. The app's Content-Security-Policy forbids eval (script-src 'self'),
// so zod must not probe `new Function` for its faster validation path: browsers report even a
// caught attempt as a CSP violation (Firefox logs it as an error).
import { z } from 'zod';

z.config({ jitless: true });
