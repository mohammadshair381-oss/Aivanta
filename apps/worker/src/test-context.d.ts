// Values handed from this package's Vitest global setup to its tests (`inject('mongoUri')`).
// Declared per package so it augments the package's own Vitest instance.
import 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    /** URI of the in-memory MongoDB replica set started by vitest.global-setup.ts. */
    mongoUri: string;
  }
}
