import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

export function registerPreact(vendorFile: string): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '/assets/preact.mjs') {
        return { url: pathToFileURL(vendorFile).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}
