import { registerHooks } from 'node:module';

const electronStub = import.meta.resolve('../packages/main/test/electron-stub.ts');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== 'electron') return nextResolve(specifier, context);
    return { url: electronStub, shortCircuit: true };
  },
});
